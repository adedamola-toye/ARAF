/**
 * ARAF Signature Greetings. Chooses the welcome message for a person from the approved library, deterministically
 * and without any AI call:
 *  - situations are tried in the approved priority order (first sign-in, special occasion, returned requests,
 *    outstanding responsibilities, unfinished work, completed work, role, weekly or monthly, time of day, general);
 *  - a message must be active, fit the person's role and companion, fit the situation and have a real value for
 *    every placeholder it uses;
 *  - the last ten messages the person saw are skipped where an alternative exists;
 *  - the same greeting is kept for the whole session;
 *  - when the library has nothing suitable, ARAF uses its built-in generic greeting rather than inventing anything.
 * A special-occasion greeting never hides responsibilities: they follow it in `followUp`.
 */
import { createHash } from "node:crypto";
import type { Db } from "../db";
import { lagosParts } from "../time";
import { CATEGORY_SITUATIONS, renderGreeting, type GreetingCategory, type GreetingValues } from "@/lib/araf-team/greeting-template";
import { briefingLine, welcomeLine, type Voice } from "@/lib/araf-team/voices";

export interface GreetingInput {
  staffId: string;
  sessionId: string | null;
  firstName: string;
  companionName: string;
  voice: Voice;
  role: string | null;
  roleLabel: string | null;
  now: Date;
  firstLogin: boolean;
  returned: number;
  outstanding: number;
  drafts: number;
  oldestDays: number | null;
}

export interface Greeting {
  headline: string;
  text: string;
  followUp: string | null;
  category: GreetingCategory;
  messageId: string | null;
  code: string | null;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function timeOfDay(now: Date): "morning" | "afternoon" | "evening" {
  const h = lagosParts(now).hour;
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

function lagosDate(now: Date) {
  const p = lagosParts(now);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Situations that apply now, in priority order, each with the sub-situations a message may be limited to. */
export function situationsFor(i: GreetingInput & { completed: number; occasion: { code: string; name: string } | null }): { category: GreetingCategory; tags: string[] }[] {
  const p = lagosParts(i.now);
  const weekday = DAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  const lastDay = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  const out: { category: GreetingCategory; tags: string[] }[] = [];
  if (i.firstLogin) out.push({ category: "FIRST_LOGIN", tags: [] });
  if (i.occasion) out.push({ category: "OCCASION", tags: [i.occasion.code] });
  if (i.returned > 0) out.push({ category: "RETURNED", tags: [] });
  if (i.outstanding > 0) out.push({ category: "URGENT", tags: [] });
  if (i.drafts > 0) out.push({ category: "UNFINISHED", tags: [] });
  if (i.completed > 0) out.push({ category: "COMPLETED", tags: [] });
  if (i.role) out.push({ category: "ROLE", tags: [] });
  if (weekday === "Monday" || weekday === "Friday") out.push({ category: "WEEKLY", tags: [weekday.toUpperCase()] });
  if (p.day <= 3) out.push({ category: "MONTHLY", tags: ["MONTH_START"] });
  else if (p.day > lastDay - 3) out.push({ category: "MONTHLY", tags: ["MONTH_END"] });
  out.push({ category: "TIME", tags: [timeOfDay(i.now).toUpperCase()] });
  out.push({ category: "GENERAL", tags: [] });
  return out.filter((x) => !CATEGORY_SITUATIONS[x.category] || x.tags.length);
}

/** The enabled special occasion covering today (Lagos), if any. */
export async function occasionToday(q: Db, now: Date) {
  const d = lagosDate(now);
  return (
    (await q.query<{ code: string; name: string }>("SELECT code, name FROM special_occasions WHERE enabled AND $1::date BETWEEN starts_on AND ends_on ORDER BY starts_on DESC, code LIMIT 1", [d])).rows[0] ??
    null
  );
}

/** ARAF's own generic greeting for a situation, used only when the approved library has nothing suitable. */
function builtIn(category: GreetingCategory, i: GreetingInput, v: GreetingValues): string {
  switch (category) {
    case "FIRST_LOGIN":
      return welcomeLine(i.voice, i.companionName);
    case "RETURNED":
    case "URGENT":
      return briefingLine(i.voice, { action: i.outstanding + i.returned, returned: i.returned, oldestDays: i.oldestDays });
    case "UNFINISHED":
      return `You have ${i.drafts} ${i.drafts === 1 ? "draft" : "drafts"} waiting. Pick up where you stopped whenever you're ready.`;
    case "OCCASION":
      return `Warm wishes to you on ${v.occasionName}.`;
    default:
      return briefingLine(i.voice, { action: 0, oldestDays: null });
  }
}

function responsibilitiesLine(i: GreetingInput): string | null {
  const n = i.returned + i.outstanding;
  if (!n) return null;
  return `You have ${n} ${n === 1 ? "item" : "items"} awaiting your attention${i.returned ? `, including ${i.returned} returned ${i.returned === 1 ? "request" : "requests"}` : ""}.`;
}

const pickIndex = (seed: string, n: number) => parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16) % n;

interface Row {
  id: string;
  code: string;
  category: GreetingCategory;
  content: string;
  roles: string[];
  situations: string[];
  voices: string[];
  priority: number;
  version: number;
}

export async function selectGreeting(q: Db, i: GreetingInput): Promise<Greeting> {
  const occasion = await occasionToday(q, i.now);
  const lp = lagosParts(i.now);
  const lagosMidnight = new Date(i.now.getTime() - ((lp.hour * 60 + lp.minute) * 60 + lp.second) * 1000 - (i.now.getTime() % 1000));
  const completed = Number((await q.query<{ n: string }>("SELECT count(*) AS n FROM tasks WHERE completed_by = $1 AND completed_at >= $2", [i.staffId, lagosMidnight])).rows[0].n);
  const tod = timeOfDay(i.now);
  const values: GreetingValues = {
    firstName: i.firstName,
    companionName: i.companionName,
    roleLabel: i.roleLabel,
    greeting: `Good ${tod}`,
    timeOfDay: tod,
    weekday: DAYS[new Date(Date.UTC(lp.year, lp.month - 1, lp.day)).getUTCDay()],
    returnedCount: i.returned,
    outstandingCount: i.outstanding,
    draftCount: i.drafts,
    completedCount: completed,
    occasionName: occasion?.name ?? null,
  };
  const headline = i.firstLogin ? `Good ${tod}, ${i.firstName}.` : `Welcome back, ${i.firstName}.`;
  const followUpFor = (cat: GreetingCategory) => (cat === "OCCASION" ? responsibilitiesLine(i) : null);

  // One greeting per session.
  if (i.sessionId) {
    const seen = (
      await q.query<{ category: GreetingCategory; message_id: string | null; content: string | null; code: string | null }>(
        `SELECT v.category, v.message_id, m.content, m.code FROM welcome_message_views v LEFT JOIN welcome_messages m ON m.id = v.message_id
          WHERE v.staff_id = $1 AND v.session_id = $2`,
        [i.staffId, i.sessionId],
      )
    ).rows[0];
    if (seen) {
      const text = (seen.content && renderGreeting(seen.content, values)) || builtIn(seen.category, i, values);
      return { headline, text, followUp: followUpFor(seen.category), category: seen.category, messageId: seen.message_id, code: seen.code };
    }
  }

  const situations = situationsFor({ ...i, completed, occasion });
  const cats = situations.map((x) => x.category);
  const rows = (
    await q.query<Row>(
      "SELECT id, code, category, content, roles, situations, voices, priority, version FROM welcome_messages WHERE active AND category = ANY($1) ORDER BY priority, code",
      [cats],
    )
  ).rows;
  const recent = new Set(
    (await q.query<{ message_id: string }>("SELECT message_id FROM welcome_message_views WHERE staff_id = $1 AND message_id IS NOT NULL ORDER BY shown_at DESC LIMIT 10", [i.staffId])).rows.map((r) => r.message_id),
  );

  let chosen: { row: Row; text: string } | null = null;
  for (const sit of situations) {
    const fits = rows
      .filter((r) => r.category === sit.category)
      .filter((r) => !r.roles.length || (i.role !== null && r.roles.includes(i.role)))
      .filter((r) => !r.voices.length || r.voices.includes(i.voice))
      .filter((r) => !r.situations.length || r.situations.some((t) => sit.tags.includes(t)))
      .map((r) => ({ row: r, text: renderGreeting(r.content, values) }))
      .filter((x): x is { row: Row; text: string } => !!x.text);
    if (sit.category === "ROLE" && !fits.length) continue;
    if (!fits.length) {
      // Nothing suitable in the library for the most important situation: use ARAF's own wording for it rather
      // than dropping to a lower-priority greeting that would hide what matters (first sign-in, returned work...).
      if (["FIRST_LOGIN", "OCCASION", "RETURNED", "URGENT", "UNFINISHED"].includes(sit.category)) {
        const text = builtIn(sit.category, i, values);
        await record(q, i, null, null, sit.category, sit.category);
        return { headline, text, followUp: followUpFor(sit.category), category: sit.category, messageId: null, code: null };
      }
      continue;
    }
    const fresh = fits.filter((x) => !recent.has(x.row.id));
    const pool = fresh.length ? fresh : fits;
    const best = Math.min(...pool.map((x) => x.row.priority));
    const top = pool.filter((x) => x.row.priority === best);
    chosen = top[pickIndex(`${i.staffId}:${i.sessionId ?? lagosDate(i.now)}`, top.length)];
    break;
  }
  if (!chosen) {
    const text = builtIn("GENERAL", i, values);
    await record(q, i, null, null, "GENERAL", "GENERAL");
    return { headline, text, followUp: null, category: "GENERAL", messageId: null, code: null };
  }
  await record(q, i, chosen.row.id, chosen.row.version, chosen.row.category, null);
  return { headline, text: chosen.text, followUp: followUpFor(chosen.row.category), category: chosen.row.category, messageId: chosen.row.id, code: chosen.row.code };
}

async function record(q: Db, i: GreetingInput, messageId: string | null, version: number | null, category: GreetingCategory, fallback: string | null) {
  await q.query(
    `INSERT INTO welcome_message_views (staff_id, session_id, message_id, version, category, fallback, shown_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (staff_id, session_id) WHERE session_id IS NOT NULL DO NOTHING`,
    [i.staffId, i.sessionId, messageId, version, category, fallback, i.now],
  );
}
