/**
 * Indicina business checks for business requests (enterprise and limited company): CAC (premium), TIN by RC number,
 * BVN identity and credit bureau for the proprietor or each director. Off unless INDICINA_ENABLED=true; it sends the
 * RC number and BVNs to Indicina, so it needs the bank's approval and a data-sharing agreement.
 *
 *  - Scheduled when a request is submitted or resubmitted (nothing is charged while it is a draft). A check re-runs
 *    only when its input (RC number or BVN) changed; a person no longer on the request is set aside.
 *  - The worker runs due checks. Each check keeps one Idempotency-Key for its whole life, so a retry replays
 *    Indicina's original answer instead of running (and billing) the check again.
 *  - The full response is stored encrypted; only a non-personal summary and ARAF's rule findings are readable.
 *  - Fixed rules only (no AI). A field Indicina did not return is "not reported" and flagged for review, never clean.
 *  - The findings inform the credit decision. They never decide it: the credit reviewer may move the request on with a
 *    recorded reason while a check is open or flagged, and the approvers see that reason.
 *
 * Indicina documents the envelopes, the BVN identity fields and the bureau summary (noHit,
 * numberOfAccountsInBadStanding). The CAC and TIN report bodies are not documented ("provider report"): ARAF reads
 * them with the candidate field names below, which must be confirmed against Indicina's sandbox before go-live.
 */
import { createHash } from "node:crypto";
import { db, withTx, type Db, type Tx } from "../db";
import type { Ctx } from "../context";
import { config } from "../config";
import { audit } from "../audit";
import { systemCtx } from "../context";
import { decryptField, encryptField, hmac } from "../crypto";
import { forbidden, gate, invalid, notFound } from "../errors";
import { holdsRole } from "./access";
import { indicinaReadiness, indicinaSource, runCheck, sessionResults, startSession, type CheckPath, type FlowResponse, type SessionResults } from "../integrations/indicina/client";

export type CheckType = "CAC" | "TIN" | "BVN_IDENTITY" | "CREDIT_BUREAU";
export type CheckStatus = "PENDING" | "COMPLETED" | "FAILED" | "SKIPPED" | "NEEDS_CUSTOMER";
export type FindingLevel = "HIGH" | "WATCH" | "LOW";
export interface Finding {
  level: FindingLevel;
  text: string;
}

export const CHECK_LABELS: Record<CheckType, string> = {
  CAC: "CAC registration",
  TIN: "Tax ID (TIN)",
  BVN_IDENTITY: "BVN identity",
  CREDIT_BUREAU: "Credit bureau",
};

/** Indicative: pending approval by Credit Risk Management. */
export const BUSINESS_CHECK_RULES = {
  status: "Indicative: pending approval by Credit Risk Management",
  minimumRegistrationMonths: 6,
  nameMatchShare: 0.7,
} as const;

export interface BusinessCheckRow {
  id: string;
  application_id: string;
  check_type: CheckType;
  subject: string;
  subject_label: string;
  input_last4: string | null;
  status: CheckStatus;
  source: "INDICINA" | "FIXTURE";
  attempts: number;
  summary: Record<string, unknown> | null;
  findings: Finding[] | null;
  error_category: string | null;
  error_message: string | null;
  created_at: Date;
  completed_at: Date | null;
}

// ------------------------------------------------------------------ name matching (pure)

const NOISE = new Set(["LTD", "LIMITED", "ENTERPRISE", "ENTERPRISES", "NIGERIA", "NIG", "PLC", "AND", "THE", "CO", "COMPANY", "VENTURES", "SYNTHETIC"]);
export function nameTokens(name: string): string[] {
  return name
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !NOISE.has(t));
}
/** Share of the shorter name's words found in the other name (order and noise words ignored). */
export function nameMatchShare(a: string, b: string): number {
  const x = nameTokens(a);
  const y = new Set(nameTokens(b));
  if (!x.length || !y.size) return 0;
  const shorter = x.length <= y.size ? x : [...y];
  const other = x.length <= y.size ? y : new Set(x);
  return shorter.filter((t) => other.has(t)).length / shorter.length;
}
const namesMatch = (a: string, b: string) => nameMatchShare(a, b) >= BUSINESS_CHECK_RULES.nameMatchShare;

// ------------------------------------------------------------------ evaluation (pure)

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const pick = (o: Record<string, unknown> | null | undefined, keys: string[]) => {
  for (const k of keys) {
    const v = o?.[k];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return null;
};
const personName = (p: unknown): string | null => {
  if (typeof p === "string") return str(p);
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  return str(pick(o, ["name", "fullName", "full_name", "fullname"])) ?? (str([pick(o, ["firstname", "firstName", "first_name"]), pick(o, ["othername", "middleName", "middle_name"]), pick(o, ["surname", "lastName", "last_name"])].filter(Boolean).join(" ")) || null);
};

/** CAC report (field names to confirm with Indicina). */
export function evaluateCac(report: Record<string, unknown> | null, expected: { businessName: string; directors: string[]; limited: boolean }, asOf: Date): { summary: Record<string, unknown>; findings: Finding[] } {
  const f: Finding[] = [];
  const name = str(pick(report, ["companyName", "company_name", "approvedName", "approved_name", "name"]));
  const status = str(pick(report, ["status", "companyStatus", "company_status"]));
  const regDate = str(pick(report, ["registrationDate", "registration_date", "dateOfRegistration", "date_of_registration"]));
  const dirRaw = pick(report, ["directors", "affiliates", "officers"]);
  const dirs = Array.isArray(dirRaw) ? dirRaw.map(personName).filter((x): x is string => !!x) : null;
  if (!name) f.push({ level: "WATCH", text: "The CAC record did not report a company name; check the full report." });
  else if (!namesMatch(name, expected.businessName)) f.push({ level: "HIGH", text: `The name at CAC is "${name}", not "${expected.businessName}".` });
  else f.push({ level: "LOW", text: `Registered at CAC as "${name}".` });
  if (!status) f.push({ level: "WATCH", text: "The CAC record did not report the company's status." });
  else if (!/^active$/i.test(status)) f.push({ level: "HIGH", text: `The company's status at CAC is ${status}.` });
  else f.push({ level: "LOW", text: "Active at CAC." });
  const reg = regDate ? Date.parse(regDate) : NaN;
  let months: number | null = null;
  if (Number.isFinite(reg)) {
    months = Math.floor((asOf.getTime() - reg) / (30.44 * 86_400_000));
    f.push(months < BUSINESS_CHECK_RULES.minimumRegistrationMonths ? { level: "WATCH", text: `Registered only ${months} month${months === 1 ? "" : "s"} ago.` } : { level: "LOW", text: `Registered ${Math.floor(months / 12)} year(s) ${months % 12} month(s) ago.` });
  }
  if (expected.limited) {
    if (!dirs) f.push({ level: "WATCH", text: "The CAC record did not report the directors; compare them with the request by hand." });
    else {
      const missing = expected.directors.filter((d) => !dirs.some((c) => namesMatch(d, c)));
      if (missing.length) f.push({ level: "HIGH", text: `Not a director at CAC: ${missing.join(", ")}.` });
      else if (expected.directors.length) f.push({ level: "LOW", text: `Every director on the request is a director at CAC (${dirs.length} on record).` });
    }
  }
  return { summary: { found: true, nameMatches: name ? namesMatch(name, expected.businessName) : null, status, registeredMonthsAgo: months, directorsOnRecord: dirs?.length ?? null }, findings: f };
}

/** TIN by RC number (field names to confirm with Indicina). */
export function evaluateTin(report: Record<string, unknown> | null, capturedTin: string | null): { summary: Record<string, unknown>; findings: Finding[] } {
  const tin = str(pick(report, ["tin", "TIN", "taxIdentificationNumber", "tax_identification_number", "firsTin", "firs_tin"]));
  const norm = (t: string) => t.replace(/[^0-9]/g, "");
  if (!tin) return { summary: { found: true, matches: null }, findings: [{ level: "WATCH", text: "No TIN was reported for this RC number; check the full report." }] };
  if (!capturedTin) return { summary: { found: true, matches: null, tinLast4: tin.slice(-4) }, findings: [{ level: "LOW", text: `TIN on record ends ${tin.slice(-4)}; none was captured on the request.` }] };
  const same = norm(tin) === norm(capturedTin);
  return { summary: { found: true, matches: same, tinLast4: tin.slice(-4) }, findings: [same ? { level: "LOW", text: "The TIN on the request matches the one registered to the RC number." } : { level: "HIGH", text: `The TIN registered to the RC number ends ${tin.slice(-4)}; the request has one ending ${capturedTin.slice(-4)}.` }] };
}

/** BVN identity (documented fields: first_name, last_name, middle_name, dob, watch_listed). Personal fields stay encrypted. */
export function evaluateBvn(data: Record<string, unknown> | null, expectedName: string): { summary: Record<string, unknown>; findings: Finding[] } {
  const f: Finding[] = [];
  const name = [str(data?.first_name), str(data?.middle_name), str(data?.last_name)].filter(Boolean).join(" ");
  const matches = name ? namesMatch(name, expectedName) || namesMatch(expectedName, name) : null;
  if (matches === null) f.push({ level: "WATCH", text: "The BVN record did not report a name." });
  else if (!matches) f.push({ level: "HIGH", text: `The name on the BVN does not match ${expectedName}.` });
  else f.push({ level: "LOW", text: `The name on the BVN matches ${expectedName}.` });
  const watch = data?.watch_listed;
  if (watch === true || watch === "true" || watch === "Yes") f.push({ level: "HIGH", text: "The BVN is on a watch list." });
  else if (watch === false || watch === "false" || watch === "No") f.push({ level: "LOW", text: "Not on a watch list." });
  return { summary: { nameMatches: matches, watchListed: watch === undefined || watch === null ? null : watch === true || watch === "true" || watch === "Yes" }, findings: f };
}

/** Credit bureau (documented summary: noHit, numberOfAccountsInBadStanding per bureau). */
export function evaluateBureau(bureaus: SessionResults["creditBureaus"]): { summary: Record<string, unknown>; findings: Finding[] } {
  const list = (bureaus ?? []).map((b) => ({
    source: b.source ?? "bureau",
    status: b.status ?? null,
    noHit: typeof b.report?.noHit === "boolean" ? (b.report.noHit as boolean) : null,
    badStanding: typeof b.report?.numberOfAccountsInBadStanding === "number" ? (b.report.numberOfAccountsInBadStanding as number) : null,
  }));
  const f: Finding[] = [];
  const label = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bCrc\b/, "CRC");
  for (const b of list) {
    if (b.status && b.status !== "completed") f.push({ level: "WATCH", text: `${label(b.source)}: no report (${b.status}).` });
    else if (b.badStanding !== null && b.badStanding > 0) f.push({ level: "HIGH", text: `${label(b.source)}: ${b.badStanding} account${b.badStanding === 1 ? "" : "s"} in bad standing.` });
    else if (b.noHit === true) f.push({ level: "LOW", text: `${label(b.source)}: no credit record.` });
    else if (b.badStanding === 0) f.push({ level: "LOW", text: `${label(b.source)}: no accounts in bad standing.` });
    else f.push({ level: "WATCH", text: `${label(b.source)}: the report did not state accounts in bad standing.` });
  }
  if (!list.length) f.push({ level: "WATCH", text: "No bureau report was returned." });
  const bad = list.reduce((t, b) => t + (b.badStanding ?? 0), 0);
  return { summary: { bureaus: list, accountsInBadStanding: list.some((b) => b.badStanding !== null) ? bad : null }, findings: f };
}

// ------------------------------------------------------------------ scheduling

interface Subject {
  checkType: CheckType;
  subject: string;
  label: string;
  input: string;
}

/** What to check for a request's current version (business requests only). */
async function subjectsFor(q: Db, appId: string, versionId?: string | null): Promise<{ subjects: Subject[]; businessName: string; applicantType: string } | null> {
  // During submission the new version is not yet saved on the request, so the caller passes it.
  const row = (
    await q.query<{ applicant_type: string; version_id: string; data: Record<string, unknown>; bvn_enc: string | null }>(
      "SELECT ap.applicant_type, v.id AS version_id, v.data, v.bvn_enc FROM applications ap JOIN application_versions v ON v.id = coalesce($2::uuid, ap.current_version_id) WHERE ap.id = $1",
      [appId, versionId ?? null],
    )
  ).rows[0];
  if (!row || (row.applicant_type !== "ENTERPRISE" && row.applicant_type !== "LIMITED")) return null;
  const d = row.data ?? {};
  const businessName = String((row.applicant_type === "LIMITED" ? d.companyName : d.businessName) ?? "").trim();
  const rc = String(d.registrationNumber ?? "").trim().toUpperCase();
  const out: Subject[] = [];
  if (rc) {
    out.push({ checkType: "CAC", subject: "BUSINESS", label: businessName || "The business", input: rc });
    out.push({ checkType: "TIN", subject: "BUSINESS", label: businessName || "The business", input: rc });
  }
  if (row.applicant_type === "ENTERPRISE" && row.bvn_enc) {
    const who = String(d.customerName ?? "Proprietor");
    const bvn = decryptField(row.bvn_enc);
    out.push({ checkType: "BVN_IDENTITY", subject: "PROPRIETOR", label: `Proprietor: ${who}`, input: bvn });
    out.push({ checkType: "CREDIT_BUREAU", subject: "PROPRIETOR", label: `Proprietor: ${who}`, input: bvn });
  }
  if (row.applicant_type === "LIMITED") {
    const dirs = (await q.query<{ position: number; full_name: string; bvn_enc: string }>("SELECT position, full_name, bvn_enc FROM application_directors WHERE version_id = $1 ORDER BY position", [row.version_id])).rows;
    for (const x of dirs) {
      const bvn = decryptField(x.bvn_enc);
      out.push({ checkType: "BVN_IDENTITY", subject: `DIRECTOR_${x.position}`, label: `Director ${x.position}: ${x.full_name}`, input: bvn });
      out.push({ checkType: "CREDIT_BUREAU", subject: `DIRECTOR_${x.position}`, label: `Director ${x.position}: ${x.full_name}`, input: bvn });
    }
  }
  return { subjects: out, businessName, applicantType: row.applicant_type };
}

const inputHash = (s: Subject) => hmac(`${s.checkType === "CAC" || s.checkType === "TIN" ? "rc" : "bvn"}:${s.input}`);

/** Called on submission and resubmission (inside the transaction). Idempotent. */
export async function scheduleBusinessChecks(tx: Tx, ctx: Ctx, appId: string, versionId?: string | null) {
  if (!config.indicina.enabled) return;
  const s = await subjectsFor(tx, appId, versionId);
  if (!s) return;
  const wanted = new Set(s.subjects.map((x) => `${x.checkType}|${x.subject}|${inputHash(x)}`));
  // Set aside live checks whose input changed or whose person is no longer on the request.
  const live = (await tx.query<{ id: string; check_type: string; subject: string; input_hash: string | null }>("SELECT id, check_type, subject, input_hash FROM business_checks WHERE application_id = $1 AND superseded_at IS NULL", [appId])).rows;
  const stale = live.filter((r) => !wanted.has(`${r.check_type}|${r.subject}|${r.input_hash}`)).map((r) => r.id);
  if (stale.length) await tx.query("UPDATE business_checks SET superseded_at = $2 WHERE id = ANY($1::uuid[])", [stale, ctx.now]);
  let added = 0;
  for (const x of s.subjects) {
    const r = await tx.query(
      `INSERT INTO business_checks (application_id, check_type, subject, subject_label, input_hash, input_last4, status, source, next_attempt_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'PENDING',$7,$8,$8)
       ON CONFLICT (application_id, check_type, subject, (coalesce(input_hash, ''))) WHERE superseded_at IS NULL DO NOTHING`,
      [appId, x.checkType, x.subject, x.label, inputHash(x), x.input.slice(-4), indicinaSource(), ctx.now],
    );
    added += r.rowCount ?? 0;
  }
  if (added || stale.length) await audit(tx, ctx, { action: "BUSINESS_CHECKS_SCHEDULED", applicationId: appId, details: { added, setAside: stale.length } });
}

// ------------------------------------------------------------------ worker

/** A stable Idempotency-Key for the Spool session of one subject and input (a retry replays the same session). */
function sessionKey(appId: string, subject: string, hash: string | null): string {
  const h = createHash("sha256").update(`araf-spool-session|${appId}|${subject}|${hash ?? ""}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface DueRow {
  id: string;
  application_id: string;
  check_type: CheckType;
  subject: string;
  subject_label: string;
  input_hash: string | null;
  session_id: string | null;
  idempotency_key: string;
  attempts: number;
}

async function finish(row: DueRow, now: Date, set: Record<string, unknown>, event: string, details: Record<string, unknown>) {
  await withTx(async (tx) => {
    const cols = Object.keys(set);
    await tx.query(`UPDATE business_checks SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`, [row.id, ...cols.map((c) => set[c])]);
    const ctx = systemCtx(now);
    await audit(tx, ctx, { action: event, actorRole: "SYSTEM", applicationId: row.application_id, details: { checkId: row.id, checkType: row.check_type, subject: row.subject, ...details } });
    // The last check of the round has settled: refresh the Credit Risk Report so it carries the results.
    const running = await tx.query("SELECT 1 FROM business_checks WHERE application_id = $1 AND status = 'PENDING' AND superseded_at IS NULL LIMIT 1", [row.application_id]);
    if (!running.rowCount) await refreshReport(tx, ctx, row.application_id);
  });
}

/** Regenerate the Credit Risk Report (a new document version) when there is a settled statement analysis. */
async function refreshReport(tx: Tx, ctx: Ctx, appId: string) {
  const { currentAnalysis } = await import("./statement-analysis");
  const a = await currentAnalysis(tx, appId);
  if (a && !["QUEUED", "PROCESSING"].includes(a.status)) await (await import("./fi-report")).saveFinancialReport(tx, ctx, a.id);
}

const PATHS: Record<CheckType, CheckPath> = { CAC: "/identity/cac-premium", TIN: "/identity/tin-rc", BVN_IDENTITY: "/bvn/identity", CREDIT_BUREAU: "/credit-bureau" };

/** Worker step: run due checks. */
export async function processBusinessChecks(now = new Date()) {
  if (!config.indicina.enabled || !(await indicinaReadiness()).ready) return 0;
  const rows = await withTx(async (tx) => {
    const r = (
      await tx.query<DueRow>(
        `SELECT id, application_id, check_type, subject, subject_label, input_hash, session_id, idempotency_key, attempts FROM business_checks
          WHERE status = 'PENDING' AND superseded_at IS NULL AND next_attempt_at <= $1 ORDER BY next_attempt_at LIMIT 10 FOR UPDATE SKIP LOCKED`,
        [now],
      )
    ).rows;
    if (r.length) await tx.query("UPDATE business_checks SET next_attempt_at = $2, attempts = attempts + 1 WHERE id = ANY($1::uuid[])", [r.map((x) => x.id), new Date(now.getTime() + 10 * 60_000)]);
    return r;
  });
  for (const c of rows) await runOne(c, now);
  return rows.length;
}

async function runOne(c: DueRow, now: Date) {
  const ids = { applicationId: c.application_id, checkId: c.id };
  const s = await subjectsFor(db, c.application_id);
  const subj = s?.subjects.find((x) => x.checkType === c.check_type && x.subject === c.subject && inputHash(x) === c.input_hash);
  if (!s || !subj) {
    await finish(c, now, { status: "SKIPPED", error_category: "NO_INPUT", error_message: "The RC number or BVN is no longer on the request.", completed_at: now, next_attempt_at: null }, "BUSINESS_CHECK_SKIPPED", {});
    return;
  }
  const retryOrFail = async (r: { outcome: string; category: string; message: string }) => {
    if (r.outcome === "RETRY" && c.attempts + 1 < config.indicina.maxAttempts) {
      await db.query("UPDATE business_checks SET next_attempt_at = $2, error_category = $3, error_message = $4 WHERE id = $1", [c.id, new Date(now.getTime() + 60_000 * 2 ** c.attempts), r.category, r.message]);
      return;
    }
    const msg =
      r.category === "INSUFFICIENT_BALANCE"
        ? "The bank's balance with the business checks service does not cover this check. A Super Admin tops it up, then the check can be run again."
        : r.category === "INVALID_INPUT"
          ? `The business checks service rejected the ${c.check_type === "CAC" || c.check_type === "TIN" ? "RC number" : "BVN"}: ${r.message}`
          : r.message;
    await finish(c, now, { status: "FAILED", error_category: r.category, error_message: msg, completed_at: now, next_attempt_at: null }, "BUSINESS_CHECK_FAILED", { category: r.category });
  };

  // One Spool session per subject and input, shared by that subject's checks.
  let sessionId = c.session_id;
  if (!sessionId) {
    const other = (await db.query<{ session_id: string }>("SELECT session_id FROM business_checks WHERE application_id = $1 AND subject = $2 AND coalesce(input_hash,'') = coalesce($3,'') AND session_id IS NOT NULL AND superseded_at IS NULL LIMIT 1", [c.application_id, c.subject, c.input_hash])).rows[0];
    sessionId = other?.session_id ?? null;
  }
  if (!sessionId) {
    const ref = (await db.query<{ ref: string }>("SELECT ref FROM applications WHERE id = $1", [c.application_id])).rows[0]?.ref ?? c.application_id;
    const metadata: Record<string, unknown> = { source: "ARAF", subject: c.subject };
    // Test data only: the stand-in needs the names to answer. Nothing extra is sent to the live service.
    if (indicinaSource() === "FIXTURE") {
      const dirs = s.subjects.filter((x) => x.checkType === "BVN_IDENTITY" && x.subject.startsWith("DIRECTOR_")).map((x) => x.label.replace(/^Director \d+: /, ""));
      Object.assign(metadata, { businessName: s.businessName, directors: dirs, subjectName: c.subject_label.replace(/^(Director \d+|Proprietor): /, ""), tin: await capturedTin(db, c.application_id) });
    }
    const r = await startSession(ids, { customerIdentifier: `${ref}:${c.subject}`, requestReference: `${ref}-${c.subject}`.slice(0, 60), metadata }, sessionKey(c.application_id, c.subject, c.input_hash));
    if (!r.ok) return retryOrFail(r);
    sessionId = r.data.sessionId;
  }
  await db.query("UPDATE business_checks SET session_id = $2 WHERE id = $1", [c.id, sessionId]);

  const body: Record<string, unknown> = c.check_type === "CAC" || c.check_type === "TIN" ? { rcNumber: subj.input } : { bvn: subj.input };
  const r = await runCheck(ids, sessionId, PATHS[c.check_type], body, c.idempotency_key);
  if (!r.ok) {
    if (r.category === "RECORD_NOT_FOUND") {
      const what = c.check_type === "CAC" ? "No company with this RC number was found at CAC." : c.check_type === "TIN" ? "No TIN was found for this RC number." : c.check_type === "BVN_IDENTITY" ? "No record was found for this BVN." : "The bureaus found no record for this BVN.";
      await finish(
        c,
        now,
        { status: "COMPLETED", summary: JSON.stringify({ found: false }), findings: JSON.stringify([{ level: c.check_type === "CREDIT_BUREAU" ? "WATCH" : "HIGH", text: what }]), completed_at: now, next_attempt_at: null, error_category: null, error_message: null, source: indicinaSource() },
        "BUSINESS_CHECK_COMPLETED",
        { found: false },
      );
      return;
    }
    return retryOrFail(r);
  }
  const flow: FlowResponse = r.data;
  if (flow.status === "awaiting_customer_action") {
    await finish(
      c,
      now,
      {
        status: "NEEDS_CUSTOMER",
        error_category: "OTP_REQUIRED",
        error_message: "The BVN check asked for an OTP from the customer. For bank-assisted requests the service must be set to skip the BVN OTP; a Super Admin arranges this, then the check can be run again.",
        completed_at: now,
        next_attempt_at: null,
      },
      "BUSINESS_CHECK_NEEDS_CUSTOMER",
      {},
    );
    return;
  }
  let payload: unknown = flow;
  let evaluated: { summary: Record<string, unknown>; findings: Finding[] };
  if (c.check_type === "CREDIT_BUREAU") {
    const res = await sessionResults(ids, sessionId);
    if (!res.ok) return retryOrFail(res);
    if (!res.data.creditBureaus?.length && c.attempts + 1 < config.indicina.maxAttempts) {
      // Reports are fetched asynchronously: look again shortly.
      await db.query("UPDATE business_checks SET next_attempt_at = $2, error_category = 'REPORT_PENDING', error_message = 'Waiting for the bureau reports.' WHERE id = $1", [c.id, new Date(now.getTime() + 60_000 * 2 ** c.attempts)]);
      return;
    }
    payload = { flow, results: { creditBureaus: res.data.creditBureaus ?? null } };
    evaluated = evaluateBureau(res.data.creditBureaus);
  } else {
    const report = flow.data && typeof flow.data === "object" ? (flow.data as Record<string, unknown>) : null;
    if (c.check_type === "CAC") {
      const dirs = s.subjects.filter((x) => x.checkType === "BVN_IDENTITY" && x.subject.startsWith("DIRECTOR_")).map((x) => x.label.replace(/^Director \d+: /, ""));
      evaluated = evaluateCac(report, { businessName: s.businessName, directors: dirs, limited: s.applicantType === "LIMITED" }, now);
    } else if (c.check_type === "TIN") evaluated = evaluateTin(report, await capturedTin(db, c.application_id));
    else evaluated = evaluateBvn(report, c.subject_label.replace(/^(Director \d+|Proprietor): /, ""));
  }
  const text = JSON.stringify(payload);
  await finish(
    c,
    now,
    {
      status: "COMPLETED",
      summary: JSON.stringify(evaluated.summary),
      findings: JSON.stringify(evaluated.findings),
      payload_enc: encryptField(text),
      completed_at: now,
      next_attempt_at: null,
      error_category: null,
      error_message: null,
      source: indicinaSource(),
    },
    "BUSINESS_CHECK_COMPLETED",
    { high: evaluated.findings.filter((x) => x.level === "HIGH").length, payloadSha256: createHash("sha256").update(text).digest("hex") },
  );
}

async function capturedTin(q: Db, appId: string): Promise<string | null> {
  const v = (await q.query<{ tin_enc: string | null; data: Record<string, unknown> }>("SELECT v.tin_enc, v.data FROM applications ap JOIN application_versions v ON v.id = ap.current_version_id WHERE ap.id = $1", [appId])).rows[0];
  if (v?.tin_enc) return decryptField(v.tin_enc);
  return typeof v?.data?.tin === "string" && v.data.tin ? (v.data.tin as string) : null;
}

// ------------------------------------------------------------------ reading, open items, acknowledgement, re-run

export async function businessChecksFor(q: Db, appId: string): Promise<BusinessCheckRow[]> {
  return (
    await q.query<BusinessCheckRow>(
      `SELECT id, application_id, check_type, subject, subject_label, input_last4, status, source, attempts, summary, findings, error_category, error_message, created_at, completed_at
         FROM business_checks WHERE application_id = $1 AND superseded_at IS NULL ORDER BY (subject <> 'BUSINESS'), subject, check_type`,
      [appId],
    )
  ).rows;
}

/** What is open or flagged: anything still running, failed or needing the customer, and every high finding. */
export function openItems(rows: BusinessCheckRow[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const what = `${CHECK_LABELS[r.check_type]} (${r.subject_label})`;
    if (r.status === "PENDING") out.push(`${what}: still running`);
    else if (r.status === "FAILED") out.push(`${what}: failed`);
    else if (r.status === "NEEDS_CUSTOMER") out.push(`${what}: needs the customer`);
    for (const f of r.findings ?? []) if (f.level === "HIGH") out.push(`${what}: ${f.text}`);
  }
  return out;
}

export interface Acknowledgement {
  id: string;
  stage: string;
  staff_name: string;
  reason: string;
  open_items: string[];
  created_at: Date;
}
export async function acknowledgementsFor(q: Db, appId: string): Promise<Acknowledgement[]> {
  return (
    await q.query<Acknowledgement>(
      "SELECT a.id, a.stage, s.full_name AS staff_name, a.reason, a.open_items, a.created_at FROM business_check_acknowledgements a JOIN staff s ON s.id = a.staff_id WHERE a.application_id = $1 ORDER BY a.created_at DESC",
      [appId],
    )
  ).rows;
}

/**
 * Credit review gate: with checks open or flagged, the reviewer moves the request on only after recording a reason
 * that covers exactly what is open now (a later change needs a new reason).
 */
export async function businessChecksGate(q: Db, appId: string) {
  if (!config.indicina.enabled) return;
  const open = openItems(await businessChecksFor(q, appId));
  if (!open.length) return;
  const ack = (await q.query<{ open_items: string[] }>("SELECT open_items FROM business_check_acknowledgements WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1", [appId])).rows[0];
  const covered = ack && open.every((o) => ack.open_items.includes(o));
  if (!covered) throw gate(`Business checks need attention: ${open.join("; ")}. Record why the request can go forward (Business checks panel), or wait for the checks.`);
}

async function creditHolder(q: Db, appId: string, staffId: string): Promise<{ stage: string } | null> {
  return (
    (
      await q.query<{ stage: string }>("SELECT stage FROM tasks WHERE application_id = $1 AND status = 'OPEN' AND assignee_id = $2 AND stage IN ('FIRST_CREDIT_REVIEW','CX_CREDIT_REVIEW','CREDIT_CORRECTION') LIMIT 1", [appId, staffId])
    ).rows[0] ?? null
  );
}

/** The credit reviewer records why the request can go forward with the open items as they stand. */
export async function acknowledgeBusinessChecks(ctx: Ctx, appId: string, reason: string) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  const why = (reason ?? "").trim();
  if (why.length < 15) throw invalid("Give the reason in a sentence or two (at least 15 characters).", { reason: "Give the reason in a sentence or two." });
  await withTx(async (tx) => {
    const holder = await creditHolder(tx, appId, actor.staffId);
    if (!holder) throw forbidden("Only the credit reviewer holding the request can record this.");
    const open = openItems(await businessChecksFor(tx, appId));
    if (!open.length) throw invalid("Nothing is open or flagged in the business checks.");
    await tx.query("INSERT INTO business_check_acknowledgements (application_id, stage, staff_id, reason, open_items, created_at) VALUES ($1,$2,$3,$4,$5,$6)", [appId, holder.stage, actor.staffId, why, JSON.stringify(open), ctx.now]);
    await audit(tx, ctx, { action: "BUSINESS_CHECKS_ACKNOWLEDGED", applicationId: appId, stage: holder.stage as never, reason: why, details: { openItems: open } });
    await refreshReport(tx, ctx, appId);
  });
}

/** Run a failed (or customer-blocked) check again: a fresh check with a new Idempotency-Key. Credit reviewer or Super Admin. */
export async function rerunBusinessCheck(ctx: Ctx, checkId: string) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  await withTx(async (tx) => {
    const c = (await tx.query<{ id: string; application_id: string; check_type: string; subject: string; subject_label: string; input_hash: string | null; input_last4: string | null; status: string; superseded_at: Date | null }>("SELECT * FROM business_checks WHERE id = $1 FOR UPDATE", [checkId])).rows[0];
    if (!c || c.superseded_at) throw notFound("Check not found.");
    const allowed = (await holdsRole(tx, actor.staffId, "SUPER_ADMIN")) || !!(await creditHolder(tx, c.application_id, actor.staffId));
    if (!allowed) throw forbidden("Only the credit reviewer holding the request or a Super Admin can run a check again.");
    if (c.status !== "FAILED" && c.status !== "NEEDS_CUSTOMER") throw invalid("Only a failed check, or one waiting for the customer, can be run again.");
    await tx.query("UPDATE business_checks SET superseded_at = $2 WHERE id = $1", [c.id, ctx.now]);
    await tx.query(
      `INSERT INTO business_checks (application_id, check_type, subject, subject_label, input_hash, input_last4, status, source, next_attempt_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'PENDING',$7,$8,$8)`,
      [c.application_id, c.check_type, c.subject, c.subject_label, c.input_hash, c.input_last4, indicinaSource(), ctx.now],
    );
    await audit(tx, ctx, { action: "BUSINESS_CHECK_RERUN", applicationId: c.application_id, details: { checkId: c.id, checkType: c.check_type, subject: c.subject } });
  });
}

/** One Credit Risk Report indicator per check: the worst finding decides its level (company and identity checks count as integrity). */
export async function businessCheckIndicators(q: Db, appId: string) {
  const rows = await businessChecksFor(q, appId);
  const RANK = { HIGH: 3, WATCH: 2, LOW: 1 } as const;
  return rows.map((r) => {
    const worst = [...(r.findings ?? [])].sort((a, b) => RANK[b.level] - RANK[a.level])[0];
    const level: "HIGH" | "WATCH" | "LOW" | "NOT_REPORTED" = r.status === "COMPLETED" ? (worst?.level ?? "NOT_REPORTED") : r.status === "SKIPPED" ? "NOT_REPORTED" : "WATCH";
    const value = r.status === "COMPLETED" ? (worst ? (worst.level === "LOW" ? "Clear" : worst.level === "HIGH" ? "Flagged" : "Review") : "Not reported") : r.status === "PENDING" ? "Running" : r.status === "NEEDS_CUSTOMER" ? "Needs the customer" : r.status === "FAILED" ? "Failed" : "Skipped";
    const evidence = r.status === "COMPLETED" ? (r.findings ?? []).filter((f) => f.level !== "LOW").map((f) => f.text).join(" ") || (r.findings ?? []).map((f) => f.text).join(" ") : (r.error_message ?? "Not yet available.");
    return {
      key: `INDICINA_${r.check_type}_${r.subject}`,
      category: (r.check_type === "CREDIT_BUREAU" ? "EXTERNAL" : "INTEGRITY") as "EXTERNAL" | "INTEGRITY",
      label: `${CHECK_LABELS[r.check_type]}: ${r.subject_label}`,
      level,
      value,
      evidence,
    };
  });
}
