/**
 * The ARAF Team: each staff member has one companion. A companion guides only; nothing here can approve,
 * decline, submit or change a facility.
 *
 * Assignment is balanced: a new person goes to the companion with the fewest active staff, ties broken at
 * random. Nothing about the person (gender, religion, ethnicity, department, seniority, role) is read.
 * The companion rows are locked for the duration, so people signing in at the same moment are counted one
 * after another and the spread stays even. Only a Super Admin can reassign, with a reason; every change is
 * written to the history table and the audit trail.
 */
import { randomInt } from "node:crypto";
import type { Db, Tx } from "../db";
import { db, withTx } from "../db";
import type { Ctx } from "../context";
import { audit } from "../audit";
import { forbidden, invalid, notFound } from "../errors";
import { holdsRole } from "./access";
import { VOICES, type Voice } from "@/lib/araf-team/voices";

export interface TeamMember {
  code: string;
  display_name: string;
  designation: string;
  avatar_path: string;
  portrait_path: string;
  active: boolean;
  accepts_new: boolean;
  voice: Voice;
}

export interface Companion extends TeamMember {
  method: "BALANCED" | "REPLACED" | "SUPER_ADMIN";
  assigned_at: Date;
}

export type GuidanceMode = "ASK" | "SHOW" | "GUIDE";
export const GUIDANCE_MODES: readonly GuidanceMode[] = ["ASK", "SHOW", "GUIDE"];

const MEMBER_COLS = "m.code, m.display_name, m.designation, m.avatar_path, m.portrait_path, m.active, m.accepts_new, m.voice";

export async function teamMembers(q: Db, opts: { activeOnly?: boolean } = {}): Promise<TeamMember[]> {
  return (await q.query<TeamMember>(`SELECT ${MEMBER_COLS} FROM araf_team_members m ${opts.activeOnly ? "WHERE m.active" : ""} ORDER BY m.sort, m.code`)).rows;
}

/** The person's companion, if they have one and it is still active. */
export async function companionFor(q: Db, staffId: string): Promise<Companion | null> {
  const r = await q.query<Companion>(
    `SELECT ${MEMBER_COLS}, a.method, a.assigned_at FROM companion_assignments a JOIN araf_team_members m ON m.code = a.member_code
      WHERE a.staff_id = $1 AND m.active`,
    [staffId],
  );
  return r.rows[0] ?? null;
}

/** Active staff per companion (suspended staff are not counted). */
export async function teamLoad(q: Db): Promise<{ code: string; staff: number }[]> {
  return (
    await q.query<{ code: string; staff: number }>(
      `SELECT m.code, count(s.id)::int AS staff
         FROM araf_team_members m
         LEFT JOIN companion_assignments a ON a.member_code = m.code
         LEFT JOIN staff s ON s.id = a.staff_id AND s.status = 'ACTIVE'
        GROUP BY m.code, m.sort ORDER BY m.sort, m.code`,
    )
  ).rows;
}

/** Pick among the companions open to new staff: fewest active staff, ties at random. Caller holds the lock. */
async function pickBalanced(tx: Tx, pick: (n: number) => number): Promise<string | null> {
  const open = (await tx.query<{ code: string }>("SELECT code FROM araf_team_members WHERE active AND accepts_new ORDER BY code FOR UPDATE")).rows;
  if (!open.length) return null;
  const load = new Map((await teamLoad(tx)).map((l) => [l.code, l.staff]));
  const min = Math.min(...open.map((o) => load.get(o.code) ?? 0));
  const tied = open.filter((o) => (load.get(o.code) ?? 0) === min).map((o) => o.code);
  return tied[Math.max(0, Math.min(tied.length - 1, pick(tied.length)))];
}

/**
 * The signed-in person's companion, assigning one on first use. If their companion has since been retired,
 * a replacement is chosen the same balanced way. Returns null when no companion is open to new staff.
 * `pick` exists for tests; it defaults to a cryptographic random choice.
 */
export async function ensureCompanion(ctx: Ctx, pick: (n: number) => number = (n) => randomInt(n)): Promise<Companion | null> {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  const existing = await companionFor(db, actor.staffId);
  if (existing) return existing;
  return withTx(async (tx) => {
    const code = await pickBalanced(tx, pick); // takes the lock first
    const prior = (await tx.query<{ member_code: string; active: boolean }>(
      "SELECT a.member_code, m.active FROM companion_assignments a JOIN araf_team_members m ON m.code = a.member_code WHERE a.staff_id = $1 FOR UPDATE OF a",
      [actor.staffId],
    )).rows[0];
    if (prior?.active) return companionFor(tx, actor.staffId); // assigned by a parallel sign-in
    if (!code) return null;
    const method = prior ? "REPLACED" : "BALANCED";
    await tx.query(
      `INSERT INTO companion_assignments (staff_id, member_code, method, assigned_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (staff_id) DO UPDATE SET member_code = EXCLUDED.member_code, method = EXCLUDED.method, assigned_by = NULL, reason = NULL, assigned_at = EXCLUDED.assigned_at`,
      [actor.staffId, code, method, ctx.now],
    );
    await tx.query(
      "INSERT INTO companion_assignment_history (staff_id, from_code, to_code, method, occurred_at) VALUES ($1,$2,$3,$4,$5)",
      [actor.staffId, prior?.member_code ?? null, code, method, ctx.now],
    );
    await audit(tx, ctx, { action: "COMPANION_ASSIGNED", details: { method, from: prior?.member_code ?? null, to: code } });
    return companionFor(tx, actor.staffId);
  });
}

async function requireSuperAdmin(tx: Tx, ctx: Ctx) {
  if (!ctx.actor || !(await holdsRole(tx, ctx.actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can manage the ARAF Team.");
  return ctx.actor;
}

function reasonOf(reason: string) {
  const why = (reason ?? "").trim();
  if (why.length < 5) throw invalid("Give the reason for the change.", { reason: "Reason required." });
  return why.slice(0, 500);
}

/** Super Admin moves a staff member to another companion, with a reason. */
export async function reassignCompanion(ctx: Ctx, staffId: string, memberCode: string, reason: string) {
  return withTx(async (tx) => {
    const actor = await requireSuperAdmin(tx, ctx);
    const why = reasonOf(reason);
    const member = (await tx.query<{ active: boolean }>("SELECT active FROM araf_team_members WHERE code = $1 FOR UPDATE", [memberCode])).rows[0];
    if (!member) throw notFound("That ARAF Team member does not exist.");
    if (!member.active) throw invalid("That ARAF Team member is not active.", { member: "Choose an active companion." });
    if (!(await tx.query("SELECT 1 FROM staff WHERE id = $1", [staffId])).rowCount) throw notFound("Staff member not found.");
    const prior = (await tx.query<{ member_code: string }>("SELECT member_code FROM companion_assignments WHERE staff_id = $1 FOR UPDATE", [staffId])).rows[0];
    if (prior?.member_code === memberCode) throw invalid("That is already their companion.", { member: "Already assigned." });
    await tx.query(
      `INSERT INTO companion_assignments (staff_id, member_code, method, assigned_by, reason, assigned_at) VALUES ($1,$2,'SUPER_ADMIN',$3,$4,$5)
       ON CONFLICT (staff_id) DO UPDATE SET member_code = EXCLUDED.member_code, method = 'SUPER_ADMIN', assigned_by = EXCLUDED.assigned_by, reason = EXCLUDED.reason, assigned_at = EXCLUDED.assigned_at`,
      [staffId, memberCode, actor.staffId, why, ctx.now],
    );
    await tx.query(
      "INSERT INTO companion_assignment_history (staff_id, from_code, to_code, method, actor_id, reason, occurred_at) VALUES ($1,$2,$3,'SUPER_ADMIN',$4,$5,$6)",
      [staffId, prior?.member_code ?? null, memberCode, actor.staffId, why, ctx.now],
    );
    await audit(tx, ctx, { action: "COMPANION_REASSIGNED", actorRole: "SUPER_ADMIN", reason: why, details: { staffId, from: prior?.member_code ?? null, to: memberCode } });
  });
}

/** Super Admin changes a companion's details or availability. Retiring one moves their staff on next sign-in. */
export async function updateTeamMember(
  ctx: Ctx,
  code: string,
  change: { displayName?: string; designation?: string; active?: boolean; acceptsNew?: boolean; voice?: Voice },
  reason: string,
) {
  return withTx(async (tx) => {
    const actor = await requireSuperAdmin(tx, ctx);
    const why = reasonOf(reason);
    const before = (await tx.query<TeamMember>(`SELECT ${MEMBER_COLS} FROM araf_team_members m WHERE m.code = $1 FOR UPDATE`, [code])).rows[0];
    if (!before) throw notFound("That ARAF Team member does not exist.");
    const name = change.displayName === undefined ? before.display_name : change.displayName.trim();
    const title = change.designation === undefined ? before.designation : change.designation.trim();
    if (name.length < 2 || name.length > 80) throw invalid("Enter the name.", { displayName: "2 to 80 characters." });
    if (title.length < 2 || title.length > 80) throw invalid("Enter the designation.", { designation: "2 to 80 characters." });
    const voice = change.voice ?? before.voice;
    if (!VOICES.includes(voice)) throw invalid("Choose a voice.", { voice: "Unknown voice." });
    const active = change.active ?? before.active;
    const acceptsNew = active ? (change.acceptsNew ?? before.accepts_new) : false;
    if (!active) {
      const others = (await tx.query("SELECT 1 FROM araf_team_members WHERE active AND code <> $1", [code])).rowCount;
      if (!others) throw invalid("At least one companion must stay active.", { active: "Keep one companion active." });
    }
    await tx.query(
      "UPDATE araf_team_members SET display_name = $2, designation = $3, active = $4, accepts_new = $5, voice = $8, updated_by = $6, updated_at = $7 WHERE code = $1",
      [code, name, title, active, acceptsNew, actor.staffId, ctx.now, voice],
    );
    await audit(tx, ctx, {
      action: "ARAF_TEAM_MEMBER_UPDATED",
      actorRole: "SUPER_ADMIN",
      reason: why,
      details: { code, before: { name: before.display_name, designation: before.designation, active: before.active, acceptsNew: before.accepts_new, voice: before.voice }, after: { name, designation: title, active, acceptsNew, voice } },
    });
  });
}

/** A staff member's assignment history, newest first. Super Admin only. */
export async function companionHistory(ctx: Ctx, staffId: string) {
  return withTx(async (tx) => {
    await requireSuperAdmin(tx, ctx);
    return (
      await tx.query<{ from_code: string | null; to_code: string; method: string; actor: string | null; reason: string | null; occurred_at: Date }>(
        `SELECT h.from_code, h.to_code, h.method, s.full_name AS actor, h.reason, h.occurred_at
           FROM companion_assignment_history h LEFT JOIN staff s ON s.id = h.actor_id WHERE h.staff_id = $1 ORDER BY h.occurred_at DESC, h.id`,
        [staffId],
      )
    ).rows;
  });
}

// ---- The person's own experience settings (only ever their own row) ----

export interface ExperiencePrefs {
  guidance_mode: GuidanceMode;
  welcomed_at: Date | null;
  last_briefing_at: Date | null;
  companion_minimised: boolean;
}

export async function experiencePrefs(q: Db, staffId: string): Promise<ExperiencePrefs> {
  const r = await q.query<ExperiencePrefs>("SELECT guidance_mode, welcomed_at, last_briefing_at, companion_minimised FROM experience_preferences WHERE staff_id = $1", [staffId]);
  return r.rows[0] ?? { guidance_mode: "SHOW", welcomed_at: null, last_briefing_at: null, companion_minimised: false };
}

export type ExperienceEvent = { kind: "MODE"; mode: GuidanceMode } | { kind: "WELCOMED" } | { kind: "BRIEFED" } | { kind: "MINIMISE"; minimised: boolean };

export async function recordExperience(q: Db, ctx: Ctx, e: ExperienceEvent) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  if (e.kind === "MODE" && !GUIDANCE_MODES.includes(e.mode)) throw invalid("Choose how you would like help.", { mode: "Unknown mode." });
  await q.query("INSERT INTO experience_preferences (staff_id, updated_at) VALUES ($1,$2) ON CONFLICT (staff_id) DO NOTHING", [actor.staffId, ctx.now]);
  if (e.kind === "MODE") await q.query("UPDATE experience_preferences SET guidance_mode = $2, updated_at = $3 WHERE staff_id = $1", [actor.staffId, e.mode, ctx.now]);
  else if (e.kind === "WELCOMED") await q.query("UPDATE experience_preferences SET welcomed_at = coalesce(welcomed_at, $2), updated_at = $2 WHERE staff_id = $1", [actor.staffId, ctx.now]);
  else if (e.kind === "BRIEFED") await q.query("UPDATE experience_preferences SET last_briefing_at = $2, updated_at = $2 WHERE staff_id = $1", [actor.staffId, ctx.now]);
  else await q.query("UPDATE experience_preferences SET companion_minimised = $2, updated_at = $3 WHERE staff_id = $1", [actor.staffId, !!e.minimised, ctx.now]);
}

// ---- Spotlight guide progress (only ever the person's own rows) ----

export type GuideEvent = "START" | "STEP" | "COMPLETE" | "LEAVE";
const GUIDE_ID = /^[a-z0-9][a-z0-9.-]{2,60}$/;

export async function recordGuide(q: Db, ctx: Ctx, guideId: string, version: number, event: GuideEvent, step = 0) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  if (!GUIDE_ID.test(guideId) || !Number.isInteger(version) || version < 1) throw invalid("Unknown guide.");
  const s = Number.isInteger(step) && step >= 0 && step < 100 ? step : 0;
  const key = [actor.staffId, guideId, version];
  if (event === "START") {
    await q.query(
      `INSERT INTO guide_progress (staff_id, guide_id, guide_version, status, last_step, started_at, updated_at) VALUES ($1,$2,$3,'STARTED',0,$4,$4)
       ON CONFLICT (staff_id, guide_id, guide_version) DO UPDATE SET status = 'STARTED', last_step = 0, started_at = $4, finished_at = NULL, updated_at = $4`,
      [...key, ctx.now],
    );
  } else if (event === "STEP") {
    await q.query("UPDATE guide_progress SET last_step = greatest(last_step, $4), updated_at = $5 WHERE staff_id = $1 AND guide_id = $2 AND guide_version = $3 AND status = 'STARTED'", [...key, s, ctx.now]);
  } else {
    await q.query(
      "UPDATE guide_progress SET status = $4, last_step = greatest(last_step, $5), finished_at = $6, updated_at = $6 WHERE staff_id = $1 AND guide_id = $2 AND guide_version = $3 AND status = 'STARTED'",
      [...key, event === "COMPLETE" ? "COMPLETED" : "LEFT", s, ctx.now],
    );
  }
}

export async function guideProgress(q: Db, staffId: string) {
  return (
    await q.query<{ guide_id: string; guide_version: number; status: string; last_step: number; finished_at: Date | null }>(
      "SELECT guide_id, guide_version, status, last_step, finished_at FROM guide_progress WHERE staff_id = $1 ORDER BY updated_at DESC",
      [staffId],
    )
  ).rows;
}

/** Super Admin roster: active staff and their companion, searchable by name or email. */
export async function companionRoster(ctx: Ctx, opts: { search?: string; limit?: number; offset?: number } = {}) {
  return withTx(async (tx) => {
    await requireSuperAdmin(tx, ctx);
    const q = (opts.search ?? "").trim().toLowerCase().slice(0, 80);
    const like = q ? `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const offset = Math.max(opts.offset ?? 0, 0);
    const rows = (
      await tx.query<{ staff_id: string; full_name: string; email: string; member_code: string | null; method: string | null; assigned_at: Date | null }>(
        `SELECT s.id AS staff_id, s.full_name, s.email, a.member_code, a.method, a.assigned_at
           FROM staff s LEFT JOIN companion_assignments a ON a.staff_id = s.id
          WHERE s.status = 'ACTIVE' AND ($3::text IS NULL OR lower(s.full_name) LIKE $3 OR s.email LIKE $3)
          ORDER BY s.full_name LIMIT $1 OFFSET $2`,
        [limit, offset, like],
      )
    ).rows;
    const total = Number(
      (await tx.query<{ n: string }>("SELECT count(*) AS n FROM staff s WHERE s.status = 'ACTIVE' AND ($1::text IS NULL OR lower(s.full_name) LIKE $1 OR s.email LIKE $1)", [like])).rows[0].n,
    );
    return { rows, total };
  });
}
