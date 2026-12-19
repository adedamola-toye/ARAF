/**
 * What the companion tells a person when they arrive: counts taken only from the signed-in person's own queue
 * and requests. No customer names, references or amounts; nothing is estimated or invented. An empty briefing
 * says so plainly.
 */
import type { Db } from "../db";
import { lagosParts } from "../time";

export interface BriefingItem {
  key: string;
  count: number;
  label: string;
  href: string;
  tone: "action" | "info";
}

export interface Briefing {
  items: BriefingItem[];
  /** Days the oldest item in the person's queue has waited (whole days), or null. */
  oldestDays: number | null;
}

export interface ExtraCounts {
  exceptions?: number;
  wakeelboost?: number;
  altphones?: number;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export async function briefingFor(q: Db, staffId: string, now: Date, extra: ExtraCounts = {}): Promise<Briefing> {
  const t = (
    await q.query<{ returned: number; review: number; oldest: Date | null }>(
      `SELECT count(*) FILTER (WHERE stage = 'INITIATOR_CORRECTION')::int AS returned,
              count(*) FILTER (WHERE stage <> 'INITIATOR_CORRECTION')::int AS review,
              min(coalesce(assigned_at, entered_at)) AS oldest
         FROM tasks WHERE status = 'OPEN' AND assignee_id = $1`,
      [staffId],
    )
  ).rows[0];
  const a = (
    await q.query<{ drafts: number; elsewhere: number }>(
      `SELECT count(*) FILTER (WHERE a.stage = 'DRAFT')::int AS drafts,
              count(*) FILTER (WHERE a.stage NOT IN ('DRAFT','INITIATOR_CORRECTION') AND t.id IS NOT NULL AND t.assignee_id IS DISTINCT FROM $1)::int AS elsewhere
         FROM applications a LEFT JOIN tasks t ON t.application_id = a.id AND t.status = 'OPEN'
        WHERE (a.initiator_id = $1 OR a.assigned_rm_id = $1) AND a.status IN ('DRAFT','IN_PROGRESS') AND a.closed_at IS NULL`,
      [staffId],
    )
  ).rows[0];
  const items: BriefingItem[] = [];
  const add = (key: string, count: number, label: string, href: string, tone: BriefingItem["tone"]) => count > 0 && items.push({ key, count, label, href, tone });
  add("returned", t.returned, plural(t.returned, "request returned to you to correct", "requests returned to you to correct"), "/queue", "action");
  add("review", t.review, plural(t.review, "item waiting for your review", "items waiting for your review"), "/queue", "action");
  add("exceptions", extra.exceptions ?? 0, plural(extra.exceptions ?? 0, "exception waiting for your decision", "exceptions waiting for your decision"), "/exceptions", "action");
  add("wakeelboost", extra.wakeelboost ?? 0, "WakeelBoost " + plural(extra.wakeelboost ?? 0, "item in your queue", "items in your queue"), "/wakeelboost", "action");
  add("altphones", extra.altphones ?? 0, "Altphones " + plural(extra.altphones ?? 0, "review waiting", "reviews waiting"), "/altphones", "action");
  add("drafts", a.drafts, plural(a.drafts, "draft to finish", "drafts to finish"), "/requests", "info");
  add("elsewhere", a.elsewhere, plural(a.elsewhere, "request with reviewers, nothing needed from you", "requests with reviewers, nothing needed from you"), "/requests", "info");
  const oldestDays = t.oldest ? Math.max(0, Math.floor((now.getTime() - new Date(t.oldest).getTime()) / 86_400_000)) : null;
  return { items, oldestDays };
}

/** The briefing opens by itself once per Lagos day. */
export function briefingDueToday(lastBriefingAt: Date | null, now: Date): boolean {
  if (!lastBriefingAt) return true;
  const d = (x: Date) => {
    const p = lagosParts(x);
    return `${p.year}-${p.month}-${p.day}`;
  };
  return d(lastBriefingAt) !== d(now);
}

export function greeting(now: Date): string {
  const h = lagosParts(now).hour;
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
