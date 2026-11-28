/**
 * Booking attribution directories (ARAF 2.0, Phase 0).
 *
 * Core Banking booking needs the originator's DAO Code, Branch Code and official email on every facility. The DAO
 * Code is entered by the originator at the start of each request (pre-filled with the code they used last). Branch
 * Codes come from the Bank's branch list, loaded by a Super Admin as CSV or Excel:
 *
 *   Branches        branch code, branch name, region (optional), state (optional), active (optional)
 *   Staff branches  email, branch codes (separated by ; or |), default branch (optional)
 *
 * Codes are text: leading zeros are kept exactly as written. Every import can be previewed first (nothing is
 * written), never deletes anything and is audited with its counts and the file fingerprint.
 *
 * Each financing request keeps a snapshot of its originator's attribution (applications.originator). It is taken
 * when the draft is created, refreshed while the request is a draft, and frozen at submission,
 * so reassignment or a later directory change never alters who originated a facility or how it is booked.
 */
import type { Db, Tx } from "../db";
import { withTx } from "../db";
import type { Ctx } from "../context";
import { audit } from "../audit";
import { sha256Hex } from "../crypto";
import { forbidden, gate, invalid } from "../errors";
import { holdsRole } from "./access";
import { parseCsv, parseXlsx } from "./directory";
import { isEnabled } from "./switches";
import { DAO_CODE_MESSAGE, normaliseDaoCode } from "@/lib/dao";

export const MAX_BOOKING_DIRECTORY_BYTES = 5 * 1024 * 1024;
export const MAX_BOOKING_DIRECTORY_ROWS = 20_000;

/** Branch codes are upper-case letters and digits, up to 12 characters. Leading zeros are significant. */
export function normaliseBranchCode(raw: string | null | undefined): string | null {
  const v = String(raw ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{1,12}$/.test(v) ? v : null;
}

export interface RowError {
  row: number;
  message: string;
}
export interface ImportSummary {
  kind: "BRANCHES" | "STAFF_ATTRIBUTION";
  dryRun: boolean;
  rows: number;
  created: number;
  updated: number;
  unchanged: number;
  errors: RowError[];
}

const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, " ").trim();
const yesNo = (v: string): boolean | null => {
  const s = norm(v);
  if (!s) return true;
  if (["yes", "y", "true", "1", "active", "open"].includes(s)) return true;
  if (["no", "n", "false", "0", "inactive", "closed"].includes(s)) return false;
  return null;
};

async function readTable(filename: string, data: Buffer): Promise<string[][]> {
  if (data.length === 0) throw invalid("The file is empty.", { file: "The file is empty." });
  if (data.length > MAX_BOOKING_DIRECTORY_BYTES) throw invalid("The file is larger than 5 MB.", { file: "File too large." });
  const ext = filename.toLowerCase().split(".").pop();
  const isZip = data.subarray(0, 4).toString("binary") === "PK\u0003\u0004";
  let table: string[][];
  if (ext === "xlsx" || isZip) {
    try {
      table = await parseXlsx(data);
    } catch {
      throw invalid("The Excel file could not be read. Save it as .xlsx, or export it as CSV UTF-8.", { file: "Unreadable Excel file." });
    }
  } else if (ext === "csv" || ext === "txt") {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw invalid("The file is not UTF-8 text. In Excel use File → Save As → CSV UTF-8.", { file: "Save as CSV UTF-8." });
    }
    table = parseCsv(text);
  } else throw invalid("Upload a .csv or .xlsx file.", { file: "Upload a .csv or .xlsx file." });
  if (table.length < 2) throw invalid("The file needs a header row and at least one data row.", { file: "No data rows." });
  if (table.length - 1 > MAX_BOOKING_DIRECTORY_ROWS) throw invalid(`The file has more than ${MAX_BOOKING_DIRECTORY_ROWS.toLocaleString()} rows.`, { file: "Too many rows." });
  return table;
}

function columns<K extends string>(header: string[], aliases: Record<K, string[]>, required: NoInfer<K>[]): Record<K, number> {
  const h = header.map(norm);
  const out = {} as Record<K, number>;
  for (const k of Object.keys(aliases) as K[]) out[k] = h.findIndex((c) => aliases[k].includes(c));
  const missing = required.filter((k) => out[k] < 0);
  if (missing.length) throw invalid(`The header row is missing: ${missing.map((m) => aliases[m][0]).join(", ")}.`, { file: "Missing columns." });
  return out;
}
const cell = (r: string[], i: number) => (i >= 0 ? String(r[i] ?? "").trim() : "");

async function requireAdmin(q: Db, ctx: Ctx) {
  if (!ctx.actor || !(await holdsRole(q, ctx.actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can load directory files.");
  return ctx.actor.staffId;
}

const BRANCH_ALIASES = {
  code: ["branch code", "code", "sol id", "sol", "branch id", "branchcode"],
  name: ["branch name", "name", "branch"],
  region: ["region"],
  state: ["state"],
  active: ["active", "status"],
};

/** Branches: adds new codes and updates existing ones. Nothing is deleted; "active = no" closes a branch. */
export async function importBranches(ctx: Ctx, p: { filename: string; data: Buffer; dryRun: boolean }): Promise<ImportSummary> {
  const table = await readTable(p.filename, p.data);
  const col = columns(table[0], BRANCH_ALIASES, ["code", "name"]);
  const errors: RowError[] = [];
  const seen = new Set<string>();
  const rows: { code: string; name: string; region: string | null; state: string | null; active: boolean }[] = [];
  table.slice(1).forEach((r, i) => {
    const row = i + 2;
    const rawCode = cell(r, col.code);
    const code = normaliseBranchCode(rawCode);
    const name = cell(r, col.name);
    const active = yesNo(cell(r, col.active));
    if (!code) return errors.push({ row, message: `Branch code "${rawCode}" is not valid (letters and digits, up to 12).` });
    if (seen.has(code)) return errors.push({ row, message: `Branch code ${code} appears more than once.` });
    if (name.length < 2) return errors.push({ row, message: `Branch ${code} has no name.` });
    if (active === null) return errors.push({ row, message: `Active must be yes or no for branch ${code}.` });
    seen.add(code);
    rows.push({ code, name, region: cell(r, col.region) || null, state: cell(r, col.state) || null, active });
  });
  return withTx(async (tx) => {
    const staffId = await requireAdmin(tx, ctx);
    const existing = new Map((await tx.query<{ code: string; name: string; region: string | null; state: string | null; active: boolean }>("SELECT code, name, region, state, active FROM branches")).rows.map((b) => [b.code, b]));
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    for (const b of rows) {
      const e = existing.get(b.code);
      if (!e) created++;
      else if (e.name === b.name && e.region === b.region && e.state === b.state && e.active === b.active) {
        unchanged++;
        continue;
      } else updated++;
      if (!p.dryRun)
        await tx.query(
          `INSERT INTO branches (code, name, region, state, active, created_at, updated_at, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$6,$7)
           ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, region = EXCLUDED.region, state = EXCLUDED.state, active = EXCLUDED.active, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`,
          [b.code, b.name, b.region, b.state, b.active, ctx.now, staffId],
        );
    }
    const summary: ImportSummary = { kind: "BRANCHES", dryRun: p.dryRun, rows: table.length - 1, created, updated, unchanged, errors };
    if (!p.dryRun) await recordImport(tx, ctx, staffId, summary, p);
    return summary;
  });
}

const STAFF_ALIASES = {
  email: ["email", "email address", "official email", "staff email", "work email", "e-mail"],
  branches: ["branch codes", "branch code", "branches", "sol id", "sol ids"],
  defaultBranch: ["default branch", "default branch code", "primary branch", "home branch"],
};

/**
 * Staff branches: the branches each person may originate for. People are matched by official email and must
 * already be provisioned in ARAF. A blank default leaves the first listed branch as the default. (DAO Codes are not
 * loaded from a file: each originator types their DAO Code at the start of a request.)
 */
export async function importStaffAttribution(ctx: Ctx, p: { filename: string; data: Buffer; dryRun: boolean }): Promise<ImportSummary> {
  const table = await readTable(p.filename, p.data);
  const col = columns(table[0], STAFF_ALIASES, ["email", "branches"]);
  return withTx(async (tx) => {
    const adminId = await requireAdmin(tx, ctx);
    const staff = new Map((await tx.query<{ id: string; email: string }>("SELECT id, email FROM staff")).rows.map((s) => [s.email, s]));
    const branches = new Set((await tx.query<{ code: string }>("SELECT code FROM branches WHERE active")).rows.map((b) => b.code));
    const current = new Map<string, string[]>();
    for (const r of (await tx.query<{ staff_id: string; branch_code: string }>("SELECT staff_id, branch_code FROM staff_branches ORDER BY is_default DESC, branch_code")).rows) {
      current.set(r.staff_id, [...(current.get(r.staff_id) ?? []), r.branch_code]);
    }
    const errors: RowError[] = [];
    const seenEmail = new Set<string>();
    const plan: { id: string; email: string; branches: string[]; def: string }[] = [];
    table.slice(1).forEach((r, i) => {
      const row = i + 2;
      const email = cell(r, col.email).toLowerCase();
      const s = staff.get(email);
      if (!email) return errors.push({ row, message: "Email is blank." });
      if (seenEmail.has(email)) return errors.push({ row, message: `${email} appears more than once.` });
      if (!s) return errors.push({ row, message: `${email} is not provisioned in ARAF. Provision the person first.` });
      seenEmail.add(email);
      const parts = cell(r, col.branches).split(/[;|,\s]+/).filter(Boolean);
      if (!parts.length) return errors.push({ row, message: `No branch codes for ${email}.` });
      const codes = parts.map((x) => normaliseBranchCode(x));
      const bad = parts.filter((_, k) => !codes[k] || !branches.has(codes[k]!));
      if (bad.length) return errors.push({ row, message: `Unknown or closed branch code(s) for ${email}: ${bad.join(", ")}. Load the branches file first.` });
      const list = [...new Set(codes as string[])];
      const rawDef = cell(r, col.defaultBranch);
      const def = rawDef ? normaliseBranchCode(rawDef) : list[0];
      if (!def || !list.includes(def)) return errors.push({ row, message: `Default branch ${rawDef} for ${email} is not one of their branches.` });
      plan.push({ id: s.id, email, branches: list, def });
    });
    let updated = 0;
    let unchanged = 0;
    for (const x of plan) {
      const before = current.get(x.id) ?? [];
      const same = x.branches.length === before.length && x.branches.every((b) => before.includes(b)) && before[0] === x.def;
      if (same) {
        unchanged++;
        continue;
      }
      updated++;
      if (p.dryRun) continue;
      await tx.query("DELETE FROM staff_branches WHERE staff_id = $1", [x.id]);
      for (const b of x.branches) await tx.query("INSERT INTO staff_branches (staff_id, branch_code, is_default, created_at) VALUES ($1,$2,$3,$4)", [x.id, b, b === x.def, ctx.now]);
      await audit(tx, ctx, { action: "STAFF_ATTRIBUTION_UPDATED", actorRole: "SUPER_ADMIN", details: { staffId: x.id, branchesBefore: before, branchesAfter: x.branches, defaultBranch: x.def } });
    }
    const summary: ImportSummary = { kind: "STAFF_ATTRIBUTION", dryRun: p.dryRun, rows: table.length - 1, created: 0, updated, unchanged, errors };
    if (!p.dryRun) await recordImport(tx, ctx, adminId, summary, p);
    return summary;
  });
}

async function recordImport(tx: Tx, ctx: Ctx, staffId: string, s: ImportSummary, p: { filename: string; data: Buffer }) {
  const counts = { rows: s.rows, created: s.created, updated: s.updated, unchanged: s.unchanged, errors: s.errors.length };
  const sha = sha256Hex(p.data);
  await tx.query("INSERT INTO booking_directory_imports (kind, filename, sha256, counts, imported_by, imported_at) VALUES ($1,$2,$3,$4,$5,$6)", [s.kind, p.filename.slice(0, 200), sha, JSON.stringify(counts), staffId, ctx.now]);
  await audit(tx, ctx, { action: "BOOKING_DIRECTORY_IMPORTED", actorRole: "SUPER_ADMIN", details: { kind: s.kind, filename: p.filename.slice(0, 200), sha256: sha, ...counts } });
}

/* ------------------------------------------------------------------ originator attribution */

export interface StaffAttribution {
  name: string;
  email: string;
  /** The DAO Code this person entered on their most recent request, offered as a starting value only. */
  lastDaoCode: string | null;
  branches: { code: string; name: string; isDefault: boolean }[];
}

export async function staffAttribution(q: Db, staffId: string): Promise<StaffAttribution> {
  const s = (await q.query<{ full_name: string; email: string }>("SELECT full_name, email FROM staff WHERE id = $1", [staffId])).rows[0];
  const last = (
    await q.query<{ dao: string | null }>(
      `SELECT COALESCE(a.originator->>'daoCode', (SELECT v.data->>'daoCode' FROM application_versions v WHERE v.application_id = a.id ORDER BY v.version_no DESC LIMIT 1)) AS dao
         FROM applications a WHERE a.initiator_id = $1 ORDER BY a.created_at DESC LIMIT 1`,
      [staffId],
    )
  ).rows[0]?.dao;
  const branches = (
    await q.query<{ code: string; name: string; is_default: boolean }>(
      "SELECT b.code, b.name, sb.is_default FROM staff_branches sb JOIN branches b ON b.code = sb.branch_code WHERE sb.staff_id = $1 AND b.active ORDER BY sb.is_default DESC, b.name",
      [staffId],
    )
  ).rows;
  return { name: s?.full_name ?? "", email: s?.email ?? "", lastDaoCode: normaliseDaoCode(last) ?? null, branches: branches.map((b) => ({ code: b.code, name: b.name, isDefault: b.is_default })) };
}

export interface OriginatorSnapshot {
  name: string;
  email: string;
  daoCode: string;
  daoSource: "ENTERED";
  branchCode: string | null;
  branchName: string | null;
  region: string | null;
  businessUnit: string | null;
  capturedAt: string;
}

/**
 * Works out the originator's booking attribution. The DAO Code is the one the originator enters on the request.
 * The branch must be one the originator may book for; with one branch it is chosen automatically, with several the
 * originator picks (default first). With no branches loaded, no branch is recorded.
 */
export async function resolveOriginator(q: Db, ctx: Ctx, p: { staffId: string; typedDao?: string | null; branchCode?: string | null; region: string | null; businessUnit: string | null }): Promise<OriginatorSnapshot> {
  const a = await staffAttribution(q, p.staffId);
  const daoCode = normaliseDaoCode(p.typedDao);
  if (!daoCode) throw invalid(DAO_CODE_MESSAGE, { daoCode: DAO_CODE_MESSAGE });
  let branch: StaffAttribution["branches"][number] | null = null;
  if (a.branches.length) {
    const wanted = p.branchCode ? normaliseBranchCode(p.branchCode) : null;
    branch = wanted ? a.branches.find((b) => b.code === wanted) ?? null : a.branches.find((b) => b.isDefault) ?? a.branches[0];
    if (!branch) throw invalid("Choose one of the branches you originate for.", { branchCode: "Choose one of your branches." });
  }
  return { name: a.name, email: a.email, daoCode, daoSource: "ENTERED", branchCode: branch?.code ?? null, branchName: branch?.name ?? null, region: p.region, businessUnit: p.businessUnit, capturedAt: ctx.now.toISOString() };
}

/**
 * At submission: take the DAO Code as it stands on the draft (the originator may have corrected it), keep the
 * chosen branch if it is still allowed, enforce the branch switch, and freeze the snapshot.
 */
export async function freezeOriginator(tx: Tx, ctx: Ctx, app: { id: string; initiator_id: string; region: string | null; business_unit: string | null; originator: OriginatorSnapshot | null }, typedDao: string | null) {
  const prev = app.originator;
  const dao = typedDao ?? prev?.daoCode ?? null;
  let snap: OriginatorSnapshot;
  try {
    snap = await resolveOriginator(tx, ctx, { staffId: app.initiator_id, typedDao: dao, branchCode: prev?.branchCode ?? null, region: app.region, businessUnit: app.business_unit });
  } catch (e) {
    if (!normaliseDaoCode(dao)) throw e;
    // The previously chosen branch is no longer one of the originator's branches: fall back to the default.
    snap = await resolveOriginator(tx, ctx, { staffId: app.initiator_id, typedDao: dao, branchCode: null, region: app.region, businessUnit: app.business_unit });
  }
  if (!snap.branchCode && (await isEnabled(tx, "BOOKING_ATTRIBUTION_REQUIRED"))) {
    throw gate("Your branch is not in the staff branch list yet. Ask a Super Admin to add it under Booking directories before you submit.");
  }
  await tx.query("UPDATE applications SET originator = $2 WHERE id = $1", [app.id, JSON.stringify(snap)]);
  app.originator = snap;
  return snap;
}

export async function directoryCounts(q: Db) {
  return (
    await q.query<{ branches: number; active_branches: number; staff_with_branch: number }>(
      `SELECT (SELECT count(*) FROM branches)::int AS branches, (SELECT count(*) FROM branches WHERE active)::int AS active_branches,
              (SELECT count(DISTINCT staff_id) FROM staff_branches)::int AS staff_with_branch`,
    )
  ).rows[0];
}

export async function recentDirectoryImports(q: Db) {
  return (
    await q.query<{ kind: string; filename: string; counts: Record<string, number>; imported_at: Date; by: string }>(
      "SELECT i.kind, i.filename, i.counts, i.imported_at, s.full_name AS by FROM booking_directory_imports i JOIN staff s ON s.id = i.imported_by ORDER BY i.imported_at DESC LIMIT 10",
    )
  ).rows;
}

export const BRANCH_TEMPLATE_CSV = "Branch code,Branch name,Region,State,Active\r\n0012,Allen Avenue Ikeja,South West,Lagos,yes\r\n0105,Wuse II Abuja,North Central,FCT,yes\r\n";
export const STAFF_ATTRIBUTION_TEMPLATE_CSV = "Email,Branch codes,Default branch\r\nfirstname.lastname@altbank.ng,0012;0105,0012\r\n";
