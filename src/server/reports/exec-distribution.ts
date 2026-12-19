/**
 * Executive Management Report and sales-line reports: who receives them, the annual targets, and sending.
 *
 * - Executive Management Report: the email list the Super Admin keeps (Reports → Report distribution).
 * - Sales-line reports (DBC North, DBC South, DBC Merchant Officers, WakeelBoost): the Unit Heads the Super Admin
 *   assigns to the line, plus any extra emails added for it.
 * - Only @altbank.ng addresses are accepted (also enforced by the database). Only a Super Admin changes anything;
 *   every change needs a reason and is audited. Nothing is deleted: removed recipients keep their history.
 * - Daily at 07:30 on business days and weekly on Friday at 16:00 (Africa/Lagos). Each period is sent once per
 *   address (report_deliveries); a run missed while the worker was down is caught up within three days.
 */
import { db, withTx, type Db } from "../db";
import type { Ctx } from "../context";
import { systemCtx } from "../context";
import { audit } from "../audit";
import { config } from "../config";
import { conflict, forbidden, invalid, notFound } from "../errors";
import { holdsRole } from "../domain/access";
import { enqueueEmail } from "../notify/outbox";
import { addDaysToDateString, lagosDate } from "../time";
import { CATCH_UP_MS } from "../jobs/schedules";
import { execFigures, holidays, isSalesLine, latestDuePeriod, LINE_LABELS, SALES_LINES, type ExecKind, type ExecPeriod, type ExecScope, type SalesLine } from "./exec-report";
import { execEmail, execPdf, execSubject, reportName } from "./exec-render";

export const EXEC_CODES: Record<ExecKind, string> = { DAILY: "EXEC_DAILY_REPORT", WEEKLY: "EXEC_WEEKLY_REPORT" };
export const REPORT_UNIT_HEAD_ROLES = ["UNIT_HEAD", "UNIT_HEAD_PAYMENTS_COLLECTIONS"] as const;
const EMAIL_RE = /^[a-z0-9._%+'-]+@altbank\.ng$/;

export function normaliseEmail(raw: string): string {
  return String(raw ?? "").trim().toLowerCase();
}
export const isBankEmail = (e: string) => EMAIL_RE.test(e);

async function requireSuperAdmin(q: Db, ctx: Ctx) {
  if (!ctx.actor || !(await holdsRole(q, ctx.actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can change report distribution.");
  return ctx.actor.staffId;
}
const needReason = (reason: string) => {
  if (String(reason ?? "").trim().length < 3) throw invalid("Give the reason.", { reason: "Give the reason." });
  return String(reason).trim();
};

// ─────────────────────────── overview ───────────────────────────

export interface Distribution {
  executive: { id: string; email: string; addedBy: string | null; addedAt: Date; reason: string }[];
  lines: { line: SalesLine; label: string; unitHeads: { id: string; name: string; email: string; ok: boolean }[]; extra: { id: string; email: string; addedBy: string | null; addedAt: Date; reason: string }[] }[];
  unitHeads: { id: string; name: string; email: string; line: SalesLine | null }[];
  targets: { year: number; rows: { line: SalesLine; label: string; annualKobo: number | null; setAt: Date | null; reason: string | null }[]; totalKobo: number }[];
  schedules: { code: string; kind: ExecKind; enabled: boolean; hour: number; minute: number }[];
  removed: { email: string; report: string; line: string | null; removedAt: Date; removedBy: string | null; reason: string }[];
  recent: { code: string; periodKey: string; audience: string; recipients: number; at: Date }[];
}

export async function distribution(q: Db, now: Date): Promise<Distribution> {
  const live = (
    await q.query<{ id: string; report: string; line: SalesLine | null; email: string; added_by: string | null; added_at: Date; reason: string }>(
      `SELECT r.id, r.report, r.line, r.email, s.full_name AS added_by, r.added_at, r.reason
         FROM report_recipients r LEFT JOIN staff s ON s.id = r.added_by WHERE r.removed_at IS NULL ORDER BY r.email`,
    )
  ).rows;
  const unitHeads = (
    await q.query<{ id: string; name: string; email: string; line: SalesLine | null }>(
      `SELECT DISTINCT s.id, s.full_name AS name, s.email, u.line
         FROM staff s JOIN role_assignments ra ON ra.staff_id = s.id AND ra.active AND ra.role = ANY($1::text[])
         LEFT JOIN unit_head_report_lines u ON u.staff_id = s.id
        WHERE s.status = 'ACTIVE' ORDER BY s.full_name`,
      [REPORT_UNIT_HEAD_ROLES],
    )
  ).rows;
  // Assigned people who are no longer active Unit Heads still show (so the Super Admin can clear them), marked not sent.
  const assigned = (
    await q.query<{ id: string; name: string; email: string; line: SalesLine; ok: boolean }>(
      `SELECT s.id, s.full_name AS name, s.email, u.line,
              (s.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.staff_id = s.id AND ra.active AND ra.role = ANY($1::text[]))) AS ok
         FROM unit_head_report_lines u JOIN staff s ON s.id = u.staff_id ORDER BY s.full_name`,
      [REPORT_UNIT_HEAD_ROLES],
    )
  ).rows;
  const year = Number(lagosDate(now).slice(0, 4));
  const tg = (await q.query<{ line: SalesLine; year: number; v: string; set_at: Date; reason: string }>("SELECT line, year, annual_kobo::text AS v, set_at, reason FROM sales_line_targets WHERE superseded_at IS NULL AND year BETWEEN $1 AND $2", [year, year + 1])).rows;
  const sch = (await q.query<{ code: string; enabled: boolean; hour: number; minute: number }>("SELECT code, enabled, hour, minute FROM schedule_settings WHERE code = ANY($1::text[])", [Object.values(EXEC_CODES)])).rows;
  const removed = (
    await q.query<{ email: string; report: string; line: string | null; removed_at: Date; removed_by: string | null; removed_reason: string }>(
      `SELECT r.email, r.report, r.line, r.removed_at, s.full_name AS removed_by, r.removed_reason FROM report_recipients r LEFT JOIN staff s ON s.id = r.removed_by
        WHERE r.removed_at IS NOT NULL ORDER BY r.removed_at DESC LIMIT 20`,
    )
  ).rows;
  const recent = (
    await q.query<{ code: string; period_key: string; audience: string; n: number; at: Date }>(
      "SELECT code, period_key, audience, count(*)::int AS n, max(created_at) AS at FROM report_deliveries GROUP BY 1, 2, 3 ORDER BY max(created_at) DESC LIMIT 15",
    )
  ).rows;
  return {
    executive: live.filter((r) => r.report === "EXECUTIVE").map((r) => ({ id: r.id, email: r.email, addedBy: r.added_by, addedAt: r.added_at, reason: r.reason })),
    lines: SALES_LINES.map((line) => ({
      line,
      label: LINE_LABELS[line],
      unitHeads: assigned.filter((a) => a.line === line).map((a) => ({ id: a.id, name: a.name, email: a.email, ok: a.ok && isBankEmail(normaliseEmail(a.email)) })),
      extra: live.filter((r) => r.report === "REGIONAL" && r.line === line).map((r) => ({ id: r.id, email: r.email, addedBy: r.added_by, addedAt: r.added_at, reason: r.reason })),
    })),
    unitHeads,
    targets: [year, year + 1].map((y) => {
      const rows = SALES_LINES.map((line) => {
        const t = tg.find((x) => x.line === line && x.year === y);
        return { line, label: LINE_LABELS[line], annualKobo: t ? Number(t.v) : null, setAt: t?.set_at ?? null, reason: t?.reason ?? null };
      });
      return { year: y, rows, totalKobo: rows.reduce((s, r) => s + (r.annualKobo ?? 0), 0) };
    }),
    schedules: (["DAILY", "WEEKLY"] as ExecKind[]).map((kind) => {
      const s = sch.find((x) => x.code === EXEC_CODES[kind]);
      return { code: EXEC_CODES[kind], kind, enabled: !!s?.enabled, hour: s?.hour ?? (kind === "DAILY" ? 7 : 16), minute: s?.minute ?? (kind === "DAILY" ? 30 : 0) };
    }),
    removed: removed.map((r) => ({ email: r.email, report: r.report, line: r.line, removedAt: r.removed_at, removedBy: r.removed_by, reason: r.removed_reason })),
    recent: recent.map((r) => ({ code: r.code, periodKey: r.period_key, audience: r.audience, recipients: r.n, at: r.at })),
  };
}

// ─────────────────────────── changes (Super Admin) ───────────────────────────

export async function addRecipient(ctx: Ctx, p: { report: "EXECUTIVE" | "REGIONAL"; line?: string | null; email: string; reason: string }) {
  return withTx(async (tx) => {
    const me = await requireSuperAdmin(tx, ctx);
    const email = normaliseEmail(p.email);
    const reason = needReason(p.reason);
    if (p.report !== "EXECUTIVE" && p.report !== "REGIONAL") throw invalid("Choose the report.");
    if (!isBankEmail(email)) throw invalid("Only @altbank.ng email addresses can receive these reports.", { email: "Use an @altbank.ng address." });
    const line = p.report === "REGIONAL" ? p.line : null;
    if (p.report === "REGIONAL" && !isSalesLine(line)) throw invalid("Choose the sales line.", { line: "Choose the sales line." });
    const dup = await tx.query("SELECT 1 FROM report_recipients WHERE report = $1 AND coalesce(line, '') = coalesce($2, '') AND email = $3 AND removed_at IS NULL", [p.report, line, email]);
    if (dup.rowCount) throw conflict(`${email} already receives this report.`);
    const r = await tx.query<{ id: string }>("INSERT INTO report_recipients (report, line, email, reason, added_by, added_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.report, line, email, reason, me, ctx.now]);
    await audit(tx, ctx, { action: "REPORT_RECIPIENT_ADDED", actorRole: "SUPER_ADMIN", reason, details: { report: p.report, line, email } });
    return { id: r.rows[0].id, email };
  });
}

export async function removeRecipient(ctx: Ctx, p: { id: string; reason: string }) {
  return withTx(async (tx) => {
    const me = await requireSuperAdmin(tx, ctx);
    const reason = needReason(p.reason);
    const r = (await tx.query<{ email: string; report: string; line: string | null }>("UPDATE report_recipients SET removed_by = $2, removed_at = $3, removed_reason = $4 WHERE id = $1 AND removed_at IS NULL RETURNING email, report, line", [p.id, me, ctx.now, reason])).rows[0];
    if (!r) throw notFound("That recipient was already removed.");
    await audit(tx, ctx, { action: "REPORT_RECIPIENT_REMOVED", actorRole: "SUPER_ADMIN", reason, details: r });
    return r;
  });
}

/** Assign a Unit Head to a sales line's report, or (line empty) stop sending them one. */
export async function setUnitHeadLine(ctx: Ctx, p: { staffId: string; line: string; reason: string }) {
  return withTx(async (tx) => {
    const me = await requireSuperAdmin(tx, ctx);
    const reason = needReason(p.reason);
    const before = (await tx.query<{ line: string }>("SELECT line FROM unit_head_report_lines WHERE staff_id = $1", [p.staffId])).rows[0]?.line ?? null;
    if (!p.line) {
      if (!before) throw notFound("This Unit Head was not receiving a sales-line report.");
      await tx.query("DELETE FROM unit_head_report_lines WHERE staff_id = $1", [p.staffId]);
      await audit(tx, ctx, { action: "UNIT_HEAD_REPORT_LINE_CLEARED", actorRole: "SUPER_ADMIN", reason, details: { staffId: p.staffId, from: before } });
      return { line: null };
    }
    if (!isSalesLine(p.line)) throw invalid("Choose the sales line.", { line: "Choose the sales line." });
    const s = (
      await tx.query<{ email: string }>(
        `SELECT s.email FROM staff s WHERE s.id = $1 AND s.status = 'ACTIVE'
            AND EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.staff_id = s.id AND ra.active AND ra.role = ANY($2::text[]))`,
        [p.staffId, REPORT_UNIT_HEAD_ROLES],
      )
    ).rows[0];
    if (!s) throw invalid("Only an active Unit Head can be assigned to a sales-line report.");
    if (!isBankEmail(normaliseEmail(s.email))) throw invalid("This Unit Head's email is not an @altbank.ng address, so they cannot receive the report. Correct their staff profile first.");
    await tx.query(
      `INSERT INTO unit_head_report_lines (staff_id, line, reason, set_by, set_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (staff_id) DO UPDATE SET line = EXCLUDED.line, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by, set_at = EXCLUDED.set_at`,
      [p.staffId, p.line, reason, me, ctx.now],
    );
    await audit(tx, ctx, { action: "UNIT_HEAD_REPORT_LINE_SET", actorRole: "SUPER_ADMIN", reason, details: { staffId: p.staffId, from: before, to: p.line } });
    return { line: p.line };
  });
}

/** Set a sales line's annual target (naira). The previous value is kept as history. */
export async function setLineTarget(ctx: Ctx, p: { line: string; year: number; annualKobo: number; reason: string }) {
  return withTx(async (tx) => {
    const me = await requireSuperAdmin(tx, ctx);
    const reason = needReason(p.reason);
    if (!isSalesLine(p.line)) throw invalid("Choose the sales line.");
    if (!Number.isInteger(p.year) || p.year < 2024 || p.year > 2100) throw invalid("Choose the year.");
    if (!Number.isSafeInteger(p.annualKobo) || p.annualKobo <= 0) throw invalid("Enter the annual target.", { amount: "Enter the annual target." });
    const prev = (await tx.query<{ v: string }>("UPDATE sales_line_targets SET superseded_at = $3 WHERE line = $1 AND year = $2 AND superseded_at IS NULL RETURNING annual_kobo::text AS v", [p.line, p.year, ctx.now])).rows[0];
    await tx.query("INSERT INTO sales_line_targets (line, year, annual_kobo, reason, set_by, set_at) VALUES ($1,$2,$3,$4,$5,$6)", [p.line, p.year, p.annualKobo, reason, me, ctx.now]);
    await audit(tx, ctx, { action: "SALES_LINE_TARGET_SET", actorRole: "SUPER_ADMIN", reason, details: { line: p.line, year: p.year, fromKobo: prev ? Number(prev.v) : null, toKobo: p.annualKobo } });
  });
}

export async function setExecSchedule(ctx: Ctx, p: { kind: ExecKind; enabled: boolean }) {
  return withTx(async (tx) => {
    const me = await requireSuperAdmin(tx, ctx);
    const code = EXEC_CODES[p.kind];
    if (!code) throw invalid("Unknown schedule.");
    await tx.query("UPDATE schedule_settings SET enabled = $2, updated_by = $3, updated_at = $4 WHERE code = $1", [code, p.enabled, me, ctx.now]);
    await audit(tx, ctx, { action: "SCHEDULE_UPDATED", actorRole: "SUPER_ADMIN", details: { code, enabled: p.enabled } });
  });
}

// ─────────────────────────── building and sending ───────────────────────────

export interface Audience {
  key: string; // 'EXECUTIVE' or the sales line
  scope: ExecScope;
  emails: string[];
}

export async function audiences(q: Db): Promise<Audience[]> {
  const live = (await q.query<{ report: string; line: SalesLine | null; email: string }>("SELECT report, line, email FROM report_recipients WHERE removed_at IS NULL")).rows;
  const uh = (
    await q.query<{ line: SalesLine; email: string }>(
      `SELECT u.line, lower(btrim(s.email)) AS email FROM unit_head_report_lines u JOIN staff s ON s.id = u.staff_id
        WHERE s.status = 'ACTIVE' AND EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.staff_id = s.id AND ra.active AND ra.role = ANY($1::text[]))`,
      [REPORT_UNIT_HEAD_ROLES],
    )
  ).rows;
  const uniq = (xs: string[]) => [...new Set(xs.map(normaliseEmail))].filter(isBankEmail).sort();
  return [
    { key: "EXECUTIVE", scope: { kind: "BANK" } as ExecScope, emails: uniq(live.filter((r) => r.report === "EXECUTIVE").map((r) => r.email)) },
    ...SALES_LINES.map((line) => ({ key: line, scope: { kind: "LINE", line } as ExecScope, emails: uniq([...uh.filter((u) => u.line === line).map((u) => u.email), ...live.filter((r) => r.report === "REGIONAL" && r.line === line).map((r) => r.email)]) })),
  ];
}

export function fileName(scope: ExecScope, p: ExecPeriod) {
  const who = scope.kind === "BANK" ? "Executive-Management-Report" : `${LINE_LABELS[scope.line].replace(/\s+/g, "-")}-Report`;
  return `ARAF-${who}-${p.kind === "WEEKLY" ? `Week${p.weekNo}` : lagosDate(new Date(p.cur.to.getTime() - 1))}-${p.year}.pdf`;
}

/** Build one audience's report and queue it to each address not yet sent this period. Returns the number queued. */
async function sendAudience(code: string, p: ExecPeriod, a: Audience, now: Date, opts: { dedupe: (email: string) => string; record: boolean }): Promise<number> {
  if (!a.emails.length) return 0;
  const f = await execFigures(db, a.scope, p);
  const mail = execEmail(f, `${config.appUrl}/email/alternative-bank-logo.png`);
  const pdf = await execPdf(f);
  return withTx(async (tx) => {
    const file = (await tx.query<{ id: string }>("INSERT INTO report_files (filename, mime_type, content, created_at) VALUES ($1,'application/pdf',$2,$3) RETURNING id", [fileName(a.scope, p), Buffer.from(pdf), now])).rows[0].id;
    let n = 0;
    for (const email of a.emails) {
      if (opts.record) {
        const ins = await tx.query<{ id: string }>("INSERT INTO report_deliveries (code, period_key, audience, email, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id", [code, p.key, a.key, email, now]);
        if (!ins.rows[0]) continue;
        const ob = await enqueueEmail(tx, now, { kind: "EXEC_REPORT", dedupeKey: opts.dedupe(email), to: [email], subject: execSubject(f), text: mail.text, html: mail.html, reportFileIds: [file] });
        await tx.query("UPDATE report_deliveries SET outbox_id = $2 WHERE id = $1", [ins.rows[0].id, ob.id]);
      } else {
        await enqueueEmail(tx, now, { kind: "EXEC_REPORT", dedupeKey: opts.dedupe(email), to: [email], subject: `[Test] ${execSubject(f)}`, text: mail.text, html: mail.html, reportFileIds: [file] });
      }
      n++;
    }
    if (!n) await tx.query("DELETE FROM report_files WHERE id = $1", [file]);
    return n;
  });
}

/** Worker: send the daily and weekly reports that are due. */
export async function runExecReports(now = new Date()): Promise<{ daily: number; weekly: number }> {
  const out = { daily: 0, weekly: 0 };
  const today = lagosDate(now);
  const hol = await holidays(db, addDaysToDateString(today, -30), addDaysToDateString(today, 1));
  for (const kind of ["DAILY", "WEEKLY"] as ExecKind[]) {
    const code = EXEC_CODES[kind];
    const s = (await db.query<{ enabled: boolean; hour: number; minute: number }>("SELECT enabled, hour, minute FROM schedule_settings WHERE code = $1", [code])).rows[0];
    if (!s?.enabled) continue;
    const p = latestDuePeriod(kind, now, hol, s.hour, s.minute, CATCH_UP_MS);
    if (!p) continue;
    const done = await db.query("SELECT 1 FROM schedule_runs WHERE code = $1 AND period_key = $2 AND finished_at IS NOT NULL", [code, p.key]);
    if (done.rowCount) continue;
    await db.query("INSERT INTO schedule_runs (code, period_key, period_start, period_end, started_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code, period_key) DO NOTHING", [code, p.key, p.cur.from, p.cur.to, now]);
    let n = 0;
    for (const a of await audiences(db)) n += await sendAudience(code, p, a, now, { dedupe: (e) => `exec:${code}:${p.key}:${a.key}:${e}`, record: true });
    await withTx(async (tx) => {
      await tx.query("UPDATE schedule_runs SET finished_at = $3, status = 'DONE' WHERE code = $1 AND period_key = $2", [code, p.key, now]);
      await audit(tx, systemCtx(now), { action: "EXEC_REPORT_RUN", details: { code, period: p.key, queued: n } });
    });
    if (kind === "DAILY") out.daily = n;
    else out.weekly = n;
  }
  return out;
}

/** Super Admin: send the latest completed period of a report to themself (marked [Test]; not recorded as sent). */
export async function sendExecTest(ctx: Ctx, p: { kind: ExecKind; audience: string }) {
  const me = await requireSuperAdmin(db, ctx);
  const email = normaliseEmail((await db.query<{ email: string }>("SELECT email FROM staff WHERE id = $1", [me])).rows[0]?.email ?? "");
  if (!isBankEmail(email)) throw invalid("Your staff email is not an @altbank.ng address, so the test cannot be sent to you.");
  const scope: ExecScope = p.audience === "EXECUTIVE" ? { kind: "BANK" } : isSalesLine(p.audience) ? { kind: "LINE", line: p.audience } : (() => { throw invalid("Choose the report."); })();
  const today = lagosDate(ctx.now);
  const hol = await holidays(db, addDaysToDateString(today, -30), addDaysToDateString(today, 1));
  const s = (await db.query<{ hour: number; minute: number }>("SELECT hour, minute FROM schedule_settings WHERE code = $1", [EXEC_CODES[p.kind]])).rows[0];
  const period = latestDuePeriod(p.kind, ctx.now, hol, s?.hour ?? (p.kind === "DAILY" ? 7 : 16), s?.minute ?? (p.kind === "DAILY" ? 30 : 0), Number.POSITIVE_INFINITY);
  if (!period) throw invalid("There is no completed period to send yet.");
  const n = await sendAudience(EXEC_CODES[p.kind], period, { key: p.audience, scope, emails: [email] }, ctx.now, { dedupe: () => `exec-test:${p.kind}:${p.audience}:${me}:${ctx.now.getTime()}`, record: false });
  await withTx((tx) => audit(tx, ctx, { action: "EXEC_REPORT_TEST_SENT", actorRole: "SUPER_ADMIN", details: { kind: p.kind, audience: p.audience, period: period.key } }));
  return { to: email, period: period.label, report: reportName({ scope }), queued: n };
}

/** "60bn", "46.67b", "500m", "₦60,000,000,000" → kobo; null when unreadable. */
export function parseTargetToKobo(raw: string): number | null {
  const s = String(raw ?? "").toLowerCase().replace(/[₦,\s]/g, "").replace(/naira$/, "");
  const m = /^(\d+(?:\.\d+)?)(bn|b|billion|m|mn|million|k|thousand)?$/.exec(s);
  if (!m) return null;
  const mult = !m[2] ? 1 : m[2].startsWith("b") ? 1e9 : m[2].startsWith("m") ? 1e6 : 1e3;
  const kobo = Math.round(Number(m[1]) * mult * 100);
  return Number.isSafeInteger(kobo) && kobo > 0 ? kobo : null;
}
