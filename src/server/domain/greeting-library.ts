/**
 * Super Admin management of the Signature Greetings library and special occasions. Every change is versioned
 * (welcome_message_versions, append-only) and written to the audit trail with a reason.
 */
import type { Db, Tx } from "../db";
import { withTx } from "../db";
import type { Ctx } from "../context";
import { audit } from "../audit";
import { forbidden, invalid, notFound } from "../errors";
import { holdsRole } from "./access";
import { ROLES } from "./roles";
import { VOICES } from "@/lib/araf-team/voices";
import { CATEGORY_SITUATIONS, contentProblems, fieldsIn, GREETING_CATEGORIES, renderGreeting, type GreetingCategory, type GreetingValues } from "@/lib/araf-team/greeting-template";

export interface MessageInput {
  code: string;
  category: GreetingCategory;
  content: string;
  roles?: string[];
  situations?: string[];
  voices?: string[];
  priority?: number;
  active?: boolean;
}

export interface MessageRow {
  id: string;
  code: string;
  category: GreetingCategory;
  content: string;
  roles: string[];
  situations: string[];
  voices: string[];
  required_fields: string[];
  priority: number;
  active: boolean;
  version: number;
  updated_at: Date;
  shown: number;
  last_shown: Date | null;
}

async function requireSuperAdmin(tx: Tx, ctx: Ctx) {
  if (!ctx.actor || !(await holdsRole(tx, ctx.actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can manage greetings.");
  return ctx.actor;
}
function reasonOf(reason: string) {
  const why = (reason ?? "").trim();
  if (why.length < 5) throw invalid("Give the reason for the change.", { reason: "Reason required." });
  return why.slice(0, 500);
}

function clean(m: MessageInput) {
  const code = (m.code ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,30}$/.test(code)) throw invalid("Give the message a short code, e.g. WM-001.", { code: "Letters, numbers and hyphens." });
  if (!GREETING_CATEGORIES.includes(m.category)) throw invalid("Choose a category.", { category: "Unknown category." });
  const content = (m.content ?? "").trim().replace(/\s+/g, " ");
  const problems = contentProblems(content);
  if (problems.length) throw invalid(problems[0], { content: problems.join(" ") });
  const roles = [...new Set((m.roles ?? []).filter(Boolean))];
  const bad = roles.filter((r) => !(ROLES as readonly string[]).includes(r));
  if (bad.length) throw invalid("Unknown role.", { roles: bad.join(", ") });
  const voices = [...new Set((m.voices ?? []).filter(Boolean))];
  if (voices.some((v) => !(VOICES as readonly string[]).includes(v))) throw invalid("Unknown companion personality.", { voices: "Unknown." });
  const situations = [...new Set((m.situations ?? []).map((x) => x.trim().toUpperCase()).filter(Boolean))];
  const allowed = CATEGORY_SITUATIONS[m.category];
  if (allowed && situations.some((x) => !allowed.includes(x))) throw invalid("That situation does not apply to this category.", { situations: `Use ${allowed.join(", ")}.` });
  if (!allowed && m.category !== "OCCASION" && situations.length) throw invalid("This category has no situations.", { situations: "Leave empty." });
  const priority = Math.round(Number(m.priority ?? 100));
  if (!(priority >= 1 && priority <= 999)) throw invalid("Priority is 1 to 999.", { priority: "1 (first) to 999." });
  return { code, category: m.category, content, roles, voices, situations, priority, required: fieldsIn(content), active: !!m.active };
}

async function snapshot(tx: Tx, ctx: Ctx, id: string, reason: string) {
  const r = (await tx.query("SELECT code, category, content, roles, situations, voices, required_fields, priority, active, version FROM welcome_messages WHERE id = $1", [id])).rows[0];
  await tx.query("INSERT INTO welcome_message_versions (message_id, version, snapshot, changed_by, reason, changed_at) VALUES ($1,$2,$3,$4,$5,$6)", [id, r.version, r, ctx.actor?.staffId ?? null, reason, ctx.now]);
  return r;
}

/** Add a message (new) or change one (same code): the version goes up and the previous one is kept. */
export async function saveMessage(ctx: Ctx, m: MessageInput, reason: string) {
  return withTx(async (tx) => {
    const actor = await requireSuperAdmin(tx, ctx);
    const why = reasonOf(reason);
    const c = clean(m);
    const existing = (await tx.query<{ id: string; version: number }>("SELECT id, version FROM welcome_messages WHERE code = $1 FOR UPDATE", [c.code])).rows[0];
    let id: string;
    if (existing) {
      id = existing.id;
      await tx.query(
        `UPDATE welcome_messages SET category=$2, content=$3, roles=$4, situations=$5, voices=$6, required_fields=$7, priority=$8, active=$9,
           version = version + 1, updated_by=$10, updated_at=$11 WHERE id=$1`,
        [id, c.category, c.content, c.roles, c.situations, c.voices, c.required, c.priority, c.active, actor.staffId, ctx.now],
      );
    } else {
      id = (
        await tx.query<{ id: string }>(
          `INSERT INTO welcome_messages (code, category, content, roles, situations, voices, required_fields, priority, active, created_by, created_at, updated_by, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$10,$11) RETURNING id`,
          [c.code, c.category, c.content, c.roles, c.situations, c.voices, c.required, c.priority, c.active, actor.staffId, ctx.now],
        )
      ).rows[0].id;
    }
    const snap = await snapshot(tx, ctx, id, why);
    await audit(tx, ctx, { action: existing ? "WELCOME_MESSAGE_CHANGED" : "WELCOME_MESSAGE_ADDED", actorRole: "SUPER_ADMIN", reason: why, details: { code: c.code, version: snap.version, active: c.active } });
    return { id, version: snap.version as number };
  });
}

export async function setMessageActive(ctx: Ctx, code: string, active: boolean, reason: string) {
  return withTx(async (tx) => {
    const actor = await requireSuperAdmin(tx, ctx);
    const why = reasonOf(reason);
    const r = (await tx.query<{ id: string; content: string }>("SELECT id, content FROM welcome_messages WHERE code = $1 FOR UPDATE", [code])).rows[0];
    if (!r) throw notFound("That message does not exist.");
    if (active && contentProblems(r.content).length) throw invalid("Fix the wording before turning it on.", { content: contentProblems(r.content).join(" ") });
    await tx.query("UPDATE welcome_messages SET active = $2, version = version + 1, updated_by = $3, updated_at = $4 WHERE id = $1", [r.id, active, actor.staffId, ctx.now]);
    const snap = await snapshot(tx, ctx, r.id, why);
    await audit(tx, ctx, { action: active ? "WELCOME_MESSAGE_ACTIVATED" : "WELCOME_MESSAGE_DEACTIVATED", actorRole: "SUPER_ADMIN", reason: why, details: { code, version: snap.version } });
  });
}

/**
 * Import many messages at once, one per line: `CODE | CATEGORY | message`, optionally `| priority`. Lines are
 * checked first; nothing is saved unless every line is valid. Imported messages start inactive unless `activate`.
 */
export async function importMessages(ctx: Ctx, text: string, activate: boolean, reason: string) {
  const lines = (text ?? "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (!lines.length) throw invalid("Paste at least one message.", { text: "One message per line." });
  if (lines.length > 500) throw invalid("Import up to 500 messages at a time.", { text: "Too many lines." });
  const parsed: MessageInput[] = [];
  const errors: string[] = [];
  lines.forEach((l, n) => {
    const parts = l.split("|").map((p) => p.trim());
    if (parts.length < 3) return void errors.push(`Line ${n + 1}: use CODE | CATEGORY | message.`);
    const [code, category, content, priority] = parts;
    const m: MessageInput = { code, category: category.toUpperCase() as GreetingCategory, content, priority: priority ? Number(priority) : 100, active: activate };
    try {
      clean(m);
      parsed.push(m);
    } catch (e) {
      errors.push(`Line ${n + 1}: ${(e as Error).message}`);
    }
  });
  const codes = parsed.map((p) => p.code.toUpperCase());
  const dup = codes.find((c, i) => codes.indexOf(c) !== i);
  if (dup) errors.push(`Code ${dup} appears more than once.`);
  if (errors.length) throw invalid(errors.slice(0, 5).join(" "), { text: errors.join("\n") });
  const why = reasonOf(reason);
  for (const m of parsed) await saveMessage(ctx, m, why);
  return { count: parsed.length };
}

export async function listMessages(q: Db): Promise<MessageRow[]> {
  return (
    await q.query<MessageRow>(
      `SELECT m.id, m.code, m.category, m.content, m.roles, m.situations, m.voices, m.required_fields, m.priority, m.active, m.version, m.updated_at,
              count(v.id)::int AS shown, max(v.shown_at) AS last_shown
         FROM welcome_messages m LEFT JOIN welcome_message_views v ON v.message_id = m.id
        GROUP BY m.id ORDER BY array_position($1::text[], m.category), m.priority, m.code`,
      [GREETING_CATEGORIES as unknown as string[]],
    )
  ).rows;
}

export async function messageHistory(q: Db, code: string) {
  return (
    await q.query<{ version: number; snapshot: { content: string; active: boolean; priority: number }; actor: string | null; reason: string | null; changed_at: Date }>(
      `SELECT h.version, h.snapshot, s.full_name AS actor, h.reason, h.changed_at
         FROM welcome_message_versions h JOIN welcome_messages m ON m.id = h.message_id LEFT JOIN staff s ON s.id = h.changed_by
        WHERE m.code = $1 ORDER BY h.version DESC`,
      [code],
    )
  ).rows;
}

/** Greetings shown, by situation, and how often ARAF had to use its built-in wording. */
export async function greetingUsage(q: Db, sinceDays = 30) {
  return (
    await q.query<{ category: string; shown: number; built_in: number }>(
      `SELECT category, count(*)::int AS shown, count(*) FILTER (WHERE message_id IS NULL)::int AS built_in
         FROM welcome_message_views WHERE shown_at >= now() - make_interval(days => $1) GROUP BY category ORDER BY shown DESC`,
      [sinceDays],
    )
  ).rows;
}

/** Sample values for previews (clearly sample; never shown to staff). */
export const PREVIEW_VALUES: GreetingValues = {
  firstName: "Michael",
  roleLabel: "Relationship Manager",
  greeting: "Good morning",
  timeOfDay: "morning",
  weekday: "Monday",
  returnedCount: 1,
  outstandingCount: 3,
  draftCount: 2,
  completedCount: 4,
  occasionName: "Eid al-Fitr",
};
export function previewMessage(content: string, companionName: string, roleLabel?: string) {
  return renderGreeting(content, { ...PREVIEW_VALUES, companionName, ...(roleLabel ? { roleLabel } : {}) });
}

// ---- Special occasions ----

export interface OccasionInput {
  code: string;
  name: string;
  kind: "ISLAMIC" | "NATIONAL" | "BANK";
  startsOn: string;
  endsOn: string;
  enabled: boolean;
  source: string;
}

export async function saveOccasion(ctx: Ctx, o: OccasionInput, reason: string) {
  return withTx(async (tx) => {
    const actor = await requireSuperAdmin(tx, ctx);
    const why = reasonOf(reason);
    const code = (o.code ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_]{1,30}$/.test(code)) throw invalid("Give the occasion a short code, e.g. EID_FITR_2027.", { code: "Letters, numbers and underscores." });
    const name = (o.name ?? "").trim();
    if (name.length < 2 || name.length > 80) throw invalid("Enter the occasion's name.", { name: "2 to 80 characters." });
    if (!["ISLAMIC", "NATIONAL", "BANK"].includes(o.kind)) throw invalid("Choose the kind of occasion.", { kind: "Unknown." });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(o.startsOn) || !/^\d{4}-\d{2}-\d{2}$/.test(o.endsOn) || o.endsOn < o.startsOn) throw invalid("Enter valid dates; the end cannot be before the start.", { dates: "Check the dates." });
    const source = (o.source ?? "").trim();
    if (source.length < 3) throw invalid("Say which approved calendar or announcement confirms these dates.", { source: "Required." });
    const before = (await tx.query("SELECT code, name, kind, starts_on, ends_on, enabled, source FROM special_occasions WHERE code = $1 FOR UPDATE", [code])).rows[0] ?? null;
    await tx.query(
      `INSERT INTO special_occasions (code, name, kind, starts_on, ends_on, enabled, source, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (code) DO UPDATE SET name=$2, kind=$3, starts_on=$4, ends_on=$5, enabled=$6, source=$7, updated_by=$8, updated_at=$9`,
      [code, name, o.kind, o.startsOn, o.endsOn, !!o.enabled, source.slice(0, 300), actor.staffId, ctx.now],
    );
    await audit(tx, ctx, { action: "SPECIAL_OCCASION_SAVED", actorRole: "SUPER_ADMIN", reason: why, details: { code, before, after: { name, kind: o.kind, startsOn: o.startsOn, endsOn: o.endsOn, enabled: !!o.enabled, source } } });
  });
}

export async function listOccasions(q: Db) {
  return (await q.query<{ code: string; name: string; kind: string; starts_on: Date; ends_on: Date; enabled: boolean; source: string }>("SELECT code, name, kind, starts_on, ends_on, enabled, source FROM special_occasions ORDER BY starts_on DESC")).rows;
}
