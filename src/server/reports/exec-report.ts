/**
 * Executive Management Report (bank-wide) and sales-line reports (the same format for one sales line): the figures.
 *
 * Every figure is a direct aggregate of ARAF's own records for the period; nothing is estimated or invented.
 * - Disbursed: disbursements recorded in ARAF (Disbursement Officer 2's approval), at the disbursed amount.
 * - Final approvals / declines: the same definitions as the performance report (performance-report.ts).
 * - Time to log a transaction: request submission → Disbursement Officer 1 recording the Core Banking deal number.
 * - Collections and overdue: retail facilities' repayment schedules and repayments recorded in ARAF (Core Banking
 *   is not connected), payments applied to the oldest instalment first.
 * - Sales lines: WakeelBoost (the WakeelBoost product), DBC Merchant Officers (requests a Merchant Officer, Lead or
 *   Head originated), DBC North and DBC South (RMs classified DBC North / South & West). Anything else counts in the
 *   bank's totals as "Other channels", with no target.
 * - Targets: the Super Admin's annual target per sales line (sales_line_targets); a month's target is one twelfth.
 *   With none for the year, no target is shown.
 * No customer names or identifiers are read or returned.
 */
import type { Db } from "../db";
import { addDaysToDateString, fromLagos, lagosDate } from "../time";
import { STAGE_LABELS, type Stage } from "../domain/stages";
import { APPROVAL_ROUTE_STAGES, POST_APPROVAL } from "../performance-report";

export type ExecKind = "DAILY" | "WEEKLY";
export interface Win {
  from: Date;
  to: Date;
}
export interface ExecPeriod {
  kind: ExecKind;
  key: string;
  sendAt: Date;
  cur: Win;
  prev: Win;
  /** Eight comparable periods, oldest first; the last is the current one. */
  trend: Win[];
  monthStart: Date;
  year: number;
  month: number;
  monthName: string;
  /** "15–19 December 2026" or "Thursday 18 December 2026". */
  label: string;
  /** "Mon 00:00 – Fri 4:00 pm WAT". */
  span: string;
  weekNo: number;
  /** "Week 51" or "Thu 18 Dec". */
  tag: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const ymd = (d: string) => d.split("-").map(Number) as [number, number, number];
const at = (d: string, h = 0, m = 0) => {
  const [y, mo, da] = ymd(d);
  return fromLagos(y, mo, da, h, m);
};
const shift = (w: Win, days: number): Win => ({ from: new Date(w.from.getTime() + days * 86_400_000), to: new Date(w.to.getTime() + days * 86_400_000) });

/** ISO week number of a date string. */
export function isoWeek(d: string): number {
  const t = new Date(`${d}T12:00:00Z`);
  const day = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((t.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
}

/** Public holidays recorded in ARAF (the holiday calendar), as a set of YYYY-MM-DD. */
export async function holidays(q: Db, from: string, to: string): Promise<Set<string>> {
  return new Set((await q.query<{ d: string }>("SELECT holiday_date::text AS d FROM altphones_holidays WHERE holiday_date BETWEEN $1 AND $2", [from, to])).rows.map((r) => r.d));
}
export const isBusinessDay = (d: string, hol: Set<string>) => weekday(d) !== 0 && weekday(d) !== 6 && !hol.has(d);
function prevBusinessDay(d: string, hol: Set<string>): string {
  let x = addDaysToDateString(d, -1);
  while (!isBusinessDay(x, hol)) x = addDaysToDateString(x, -1);
  return x;
}

/** The daily window reported on business day `d`: from the previous business day 00:00 to `d` 00:00. */
function dailyWindow(d: string, hol: Set<string>): Win {
  return { from: at(prevBusinessDay(d, hol)), to: at(d) };
}

function fmtDay(d: string, withYear = true) {
  const [y, m, da] = ymd(d);
  return `${DAYS[weekday(d)]} ${da} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ""}`;
}

/** The daily report sent on business day `d` (07:30 by default). */
export function dailyPeriod(d: string, hol: Set<string>, hour = 7, minute = 30): ExecPeriod {
  const cur = dailyWindow(d, hol);
  const sends: string[] = [d];
  while (sends.length < 8) sends.unshift(prevBusinessDay(sends[0], hol));
  const first = lagosDate(cur.from);
  const last = addDaysToDateString(d, -1);
  const [y, m] = ymd(last);
  const [fy, fm, fd] = ymd(first);
  const [, lm, ld] = ymd(last);
  const label = first === last ? fmtDay(first) : fm === lm ? `${DAYS[weekday(first)]} ${fd} – ${DAYS[weekday(last)]} ${ld} ${MONTHS[lm - 1]} ${y}` : `${fmtDay(first, fy !== y)} – ${fmtDay(last)}`;
  return {
    kind: "DAILY",
    key: `D${d}`,
    sendAt: at(d, hour, minute),
    cur,
    prev: shift(cur, -7),
    trend: sends.map((s) => dailyWindow(s, hol)),
    monthStart: fromLagos(y, m, 1),
    year: y,
    month: m,
    monthName: MONTHS[m - 1],
    label,
    span: first === last ? "00:00 – 24:00 WAT" : `${DAYS[weekday(first)].slice(0, 3)} 00:00 – ${DAYS[weekday(d)].slice(0, 3)} 00:00 WAT`,
    weekNo: isoWeek(last),
    tag: first === last ? `${DAYS[weekday(last)].slice(0, 3)} ${ld} ${MONTHS[lm - 1].slice(0, 3)}` : `${DAYS[weekday(first)].slice(0, 3)}–${DAYS[weekday(last)].slice(0, 3)} ${ld} ${MONTHS[lm - 1].slice(0, 3)}`,
  };
}

/** The weekly report for the week whose Friday is `friday`: Monday 00:00 to Friday 16:00 (by default). */
export function weeklyPeriod(friday: string, hour = 16, minute = 0): ExecPeriod {
  const monday = addDaysToDateString(friday, -4);
  const cur: Win = { from: at(monday), to: at(friday, hour, minute) };
  const [y, m, d] = ymd(friday);
  const [, mm, md] = ymd(monday);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const clock = `${h12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "am" : "pm"}`;
  return {
    kind: "WEEKLY",
    key: `W${monday}`,
    sendAt: cur.to,
    cur,
    prev: shift(cur, -7),
    trend: Array.from({ length: 8 }, (_, i) => shift(cur, -7 * (7 - i))),
    monthStart: fromLagos(y, m, 1),
    year: y,
    month: m,
    monthName: MONTHS[m - 1],
    label: mm === m ? `${md}–${d} ${MONTHS[m - 1]} ${y}` : `${md} ${MONTHS[mm - 1]} – ${d} ${MONTHS[m - 1]} ${y}`,
    span: `Mon 00:00 – Fri ${clock} WAT`,
    weekNo: isoWeek(friday),
    tag: `Week ${isoWeek(friday)}`,
  };
}

/** The most recent period of this kind whose send time has passed (within `catchUpMs`), or null. */
export function latestDuePeriod(kind: ExecKind, now: Date, hol: Set<string>, hour: number, minute: number, catchUpMs: number): ExecPeriod | null {
  const today = lagosDate(now);
  for (let i = 0; i <= 7; i++) {
    const d = addDaysToDateString(today, -i);
    if (kind === "DAILY" ? !isBusinessDay(d, hol) : weekday(d) !== 5) continue;
    const p = kind === "DAILY" ? dailyPeriod(d, hol, hour, minute) : weeklyPeriod(d, hour, minute);
    if (p.sendAt <= now) return now.getTime() - p.sendAt.getTime() <= catchUpMs ? p : null;
  }
  return null;
}

// ─────────────────────────── figures ───────────────────────────

export const SALES_LINES = ["DBC_NORTH", "DBC_SOUTH", "DBC_MO", "WAKEELBOOST"] as const;
export type SalesLine = (typeof SALES_LINES)[number];
export const LINE_LABELS: Record<SalesLine | "OTHER", string> = { DBC_NORTH: "DBC North", DBC_SOUTH: "DBC South", DBC_MO: "DBC Merchant Officers", WAKEELBOOST: "WakeelBoost", OTHER: "Other channels" };
export const isSalesLine = (x: unknown): x is SalesLine => (SALES_LINES as readonly unknown[]).includes(x);

/** The sales line of an application (alias a), with rm_classifications joined as rc (see LINE_JOIN). */
export const LINE_SQL = `CASE WHEN a.product_code IS NULL OR a.product_code = 'WAKEELBOOST' THEN 'WAKEELBOOST'
      WHEN a.initiator_role IN ('MERCHANT_OFFICER','MERCHANT_OFFICER_LEAD','MERCHANT_OFFICER_HEAD') THEN 'DBC_MO'
      WHEN coalesce(a.routing_segment, rc.segment) = 'DBC' AND rc.dbc_region = 'NORTH' THEN 'DBC_NORTH'
      WHEN coalesce(a.routing_segment, rc.segment) = 'DBC' AND rc.dbc_region = 'SOUTH_WEST' THEN 'DBC_SOUTH'
      ELSE 'OTHER' END`;
export const LINE_JOIN = "LEFT JOIN rm_classifications rc ON rc.staff_id = a.initiator_id AND a.initiator_role = 'RM'";

export type ExecScope = { kind: "BANK" } | { kind: "LINE"; line: SalesLine };

export interface Share {
  name: string;
  kobo: number;
  count: number;
  sharePct: number;
  changePct: number | null;
}
export interface Attention {
  title: string;
  detail: string;
  figure: string;
}
export interface ExecFigures {
  scope: ExecScope;
  period: ExecPeriod;
  disbursed: { kobo: number; count: number; prevKobo: number; changePct: number | null; trend: number[]; highestInTrend: boolean };
  month: { kobo: number; targetKobo: number | null; pct: number | null; businessDaysPct: number; onPace: boolean | null };
  approvals: { approved: number; declined: number; ratePct: number | null; prevRatePct: number | null };
  timeToLog: { avgHours: number | null; medianHours: number | null; count: number; prevAvgHours: number | null; within3BdPct: number | null };
  collections: { dueKobo: number; collectedKobo: number; ratePct: number | null; prevRatePct: number | null };
  book: { facilities: number; outstandingKobo: number; overdueKobo: number; overduePct: number | null; prevOverduePct: number | null; ageing: { label: string; kobo: number }[] };
  /** Sales lines (bank report) or the states the line's business came from (a sales line's report). */
  areas: Share[];
  topState: { name: string; kobo: number } | null;
  products: Share[];
  attention: Attention[];
}

const pctChange = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev) * 100 : null);
const inW = (t: Date | string | null, w: Win) => {
  if (!t) return false;
  const x = new Date(t).getTime();
  return x >= w.from.getTime() && x < w.to.getTime();
};
const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s(-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase()).replace(/\bFct\b/, "FCT");

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Business days (Mon–Fri, not a recorded holiday) in [from, to] inclusive. */
function businessDays(from: string, to: string, hol: Set<string>) {
  let n = 0;
  for (let d = from; d <= to; d = addDaysToDateString(d, 1)) if (isBusinessDay(d, hol)) n++;
  return n;
}

export async function execFigures(q: Db, scope: ExecScope, p: ExecPeriod): Promise<ExecFigures> {
  const inScope = (line: string) => scope.kind === "BANK" || line === scope.line;
  const earliest = new Date(Math.min(p.trend[0].from.getTime(), p.monthStart.getTime(), p.prev.from.getTime()));
  const end = p.cur.to;

  // Disbursements (the current, previous and trend periods, and the month so far).
  const disb = (
    await q.query<{ amount_kobo: string; recorded_at: Date; region: string | null; product: string; line: string }>(
      `SELECT d.amount_kobo, d.recorded_at, a.region, coalesce(a.product_label, 'WakeelBoost') AS product, ${LINE_SQL} AS line
         FROM disbursements d JOIN applications a ON a.id = d.application_id ${LINE_JOIN}
        WHERE d.recorded_at >= $1 AND d.recorded_at < $2`,
      [earliest, end],
    )
  ).rows.filter((r) => inScope(r.line));
  const sumIn = (w: Win, f: (r: (typeof disb)[number]) => boolean = () => true) => disb.filter((r) => inW(r.recorded_at, w) && f(r)).reduce((s, r) => s + Number(r.amount_kobo), 0);
  const countIn = (w: Win) => disb.filter((r) => inW(r.recorded_at, w)).length;
  const trend = p.trend.map((w) => sumIn(w));
  const curKobo = trend[trend.length - 1];
  const prevKobo = sumIn(p.prev);

  // Month to date against approved targets.
  const monthW: Win = { from: p.monthStart, to: end };
  const monthKobo = sumIn(monthW);
  const monthStr = `${p.year}-${String(p.month).padStart(2, "0")}-01`;
  const annual = (await q.query<{ line: string; v: string }>("SELECT line, annual_kobo::text AS v FROM sales_line_targets WHERE year = $1 AND superseded_at IS NULL", [p.year])).rows.filter((r) => inScope(r.line));
  const targetKobo = Math.round(annual.reduce((s, r) => s + Number(r.v), 0) / 12) || null;
  const lastDay = lagosDate(new Date(end.getTime() - 1));
  const monthEnd = addDaysToDateString(`${p.month === 12 ? p.year + 1 : p.year}-${String((p.month % 12) + 1).padStart(2, "0")}-01`, -1);
  const hol = await holidays(q, monthStr, monthEnd);
  const bdTotal = businessDays(monthStr, monthEnd, hol);
  const bdDone = businessDays(monthStr, lastDay, hol);
  const businessDaysPct = bdTotal ? (bdDone / bdTotal) * 100 : 0;
  const monthPct = targetKobo ? (monthKobo / targetKobo) * 100 : null;

  // Final approvals and declines (performance-report definitions).
  const decided = (
    await q.query<{ approved_at: Date | null; rejected_at: Date | null; stage: string; product_code: string | null; line: string }>(
      `SELECT a.stage, a.product_code, ${LINE_SQL} AS line, a.rejected_at,
              (SELECT max(d.created_at) FROM decisions d WHERE d.application_id = a.id AND d.invalidated_at IS NULL AND d.action IN ('APPROVE','PROCEED')
                  AND d.stage IN ('DIVISIONAL_HEAD_REVIEW','UNIT_HEAD_REVIEW')) AS approved_at
         FROM applications a ${LINE_JOIN}
        WHERE a.submitted_at IS NOT NULL AND (a.rejected_at >= $1 OR EXISTS (SELECT 1 FROM decisions d WHERE d.application_id = a.id AND d.created_at >= $1))`,
      [p.prev.from],
    )
  ).rows.filter((r) => inScope(r.line));
  const isApproved = (r: (typeof decided)[number]) => POST_APPROVAL.includes(r.stage) || (!!r.approved_at && !(r.product_code && APPROVAL_ROUTE_STAGES.includes(r.stage)));
  const appr = (w: Win) => decided.filter((r) => isApproved(r) && inW(r.approved_at, w)).length;
  const decl = (w: Win) => decided.filter((r) => r.stage === "REJECTED" && inW(r.rejected_at, w)).length;
  const rate = (w: Win) => (appr(w) + decl(w) ? (appr(w) / (appr(w) + decl(w))) * 100 : null);

  // Time to log: submission → Disbursement Officer 1 records the Core Banking deal number.
  const legs = (
    await q.query<{ initiated_at: Date; submitted_at: Date; line: string }>(
      `SELECT l.initiated_at, a.submitted_at, ${LINE_SQL} AS line
         FROM disbursement_legs l JOIN applications a ON a.id = l.application_id ${LINE_JOIN}
        WHERE l.level = 1 AND l.deal_number IS NOT NULL AND l.initiated_at >= $1 AND l.initiated_at < $2 AND a.submitted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM disbursement_legs e WHERE e.application_id = l.application_id AND e.level = 1 AND e.initiated_at < l.initiated_at)`,
      [p.prev.from, end],
    )
  ).rows.filter((r) => inScope(r.line));
  const hoursOf = (w: Win) => legs.filter((r) => inW(r.initiated_at, w)).map((r) => (new Date(r.initiated_at).getTime() - new Date(r.submitted_at).getTime()) / 3_600_000);
  const curHours = hoursOf(p.cur);
  const prevHours = hoursOf(p.prev);
  const avg = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const holLegs = await holidays(q, lagosDate(p.prev.from), lagosDate(end));
  const within3 = legs
    .filter((r) => inW(r.initiated_at, p.cur))
    .filter((r) => {
      const a = lagosDate(new Date(r.submitted_at));
      const b = lagosDate(new Date(r.initiated_at));
      return businessDays(addDaysToDateString(a, 1), b, holLegs) <= 3;
    }).length;

  // Repayments: retail facilities, oldest instalment first.
  const facs = (
    await q.query<{ id: string; total: string; line: string; status: string }>(
      `SELECT f.id, f.total_payable_kobo::text AS total, ${LINE_SQL} AS line, f.status FROM facilities f JOIN applications a ON a.id = f.application_id ${LINE_JOIN}
        WHERE f.status IN ('ACTIVE','IN_ARREARS','RESTRUCTURED','SETTLED','CLOSED')`,
    )
  ).rows.filter((r) => inScope(r.line));
  const ids = facs.map((f) => f.id);
  const inst = ids.length ? (await q.query<{ facility_id: string; due: string; amt: string }>("SELECT facility_id, due_date::text AS due, amount_kobo::text AS amt FROM repayment_instalments WHERE facility_id = ANY($1::uuid[]) ORDER BY facility_id, seq", [ids])).rows : [];
  const evs = ids.length ? (await q.query<{ facility_id: string; t: string; amt: string; vd: string }>("SELECT facility_id, event_type AS t, amount_kobo::text AS amt, value_date::text AS vd FROM repayment_events WHERE facility_id = ANY($1::uuid[])", [ids])).rows : [];
  const instBy = new Map<string, { due: string; amt: number }[]>();
  for (const i of inst) (instBy.get(i.facility_id) ?? instBy.set(i.facility_id, []).get(i.facility_id)!).push({ due: i.due, amt: Number(i.amt) });
  const paidAsOf = (fid: string, date: string) => evs.filter((e) => e.facility_id === fid && e.vd <= date).reduce((s, e) => s + (e.t === "RECEIVED" ? 1 : -1) * Number(e.amt), 0);
  const collectionsFor = (w: Win) => {
    const a = lagosDate(w.from);
    const b = lagosDate(new Date(w.to.getTime() - 1));
    let due = 0;
    let got = 0;
    for (const f of facs) {
      const xs = instBy.get(f.id) ?? [];
      const before = xs.filter((i) => i.due < a).reduce((s, i) => s + i.amt, 0);
      const inWin = xs.filter((i) => i.due >= a && i.due <= b).reduce((s, i) => s + i.amt, 0);
      if (!inWin) continue;
      due += inWin;
      got += Math.min(inWin, Math.max(0, paidAsOf(f.id, b) - before));
    }
    return { due, got, rate: due ? (got / due) * 100 : null };
  };
  const colCur = collectionsFor(p.cur);
  const colPrev = collectionsFor(p.prev);
  const bookAt = (date: string) => {
    let outstanding = 0;
    let overdue = 0;
    let n = 0;
    const ageing = [0, 0, 0, 0];
    for (const f of facs) {
      if (!["ACTIVE", "IN_ARREARS", "RESTRUCTURED"].includes(f.status)) continue;
      const xs = instBy.get(f.id) ?? [];
      const paid = paidAsOf(f.id, date);
      const due = xs.filter((i) => i.due <= date).reduce((s, i) => s + i.amt, 0);
      const od = Math.max(0, due - paid);
      outstanding += Math.max(0, Number(f.total) - paid);
      n++;
      if (!od) continue;
      overdue += od;
      let cum = 0;
      let first: string | null = null;
      for (const i of xs) {
        cum += i.amt;
        if (cum > paid) {
          first = i.due;
          break;
        }
      }
      const dpd = first ? Math.round((Date.parse(date) - Date.parse(first)) / 86_400_000) : 0;
      ageing[dpd <= 30 ? 0 : dpd <= 60 ? 1 : dpd <= 90 ? 2 : 3] += od;
    }
    return { outstanding, overdue, n, ageing, pct: outstanding ? (overdue / outstanding) * 100 : null };
  };
  const bookNow = bookAt(lastDay);
  const bookPrev = bookAt(lagosDate(new Date(p.prev.to.getTime() - 1)));

  // Sales lines (or, for one line, the states its business came from) and products.
  const shares = (key: (r: (typeof disb)[number]) => string): Share[] => {
    const m = new Map<string, { cur: number; n: number; prev: number }>();
    for (const r of disb) {
      const k = key(r);
      const g = m.get(k) ?? { cur: 0, n: 0, prev: 0 };
      if (inW(r.recorded_at, p.cur)) {
        g.cur += Number(r.amount_kobo);
        g.n++;
      } else if (inW(r.recorded_at, p.prev)) g.prev += Number(r.amount_kobo);
      m.set(k, g);
    }
    return [...m.entries()]
      .filter(([, g]) => g.cur > 0 || g.prev > 0)
      .map(([name, g]) => ({ name, kobo: g.cur, count: g.n, sharePct: curKobo ? (g.cur / curKobo) * 100 : 0, changePct: pctChange(g.cur, g.prev) }))
      .sort((a, b) => b.kobo - a.kobo || a.name.localeCompare(b.name));
  };
  const areas = scope.kind === "BANK" ? shares((r) => LINE_LABELS[r.line as SalesLine | "OTHER"] ?? "Other channels") : shares((r) => (r.region ? titleCase(r.region) : "No state"));
  const states = shares((r) => (r.region ? titleCase(r.region) : "No state")).filter((s) => s.name !== "No state" && s.kobo > 0);
  const products = shares((r) => r.product);

  // Needs attention: steps running over their service target (with the queue waiting now), and rules on the figures.
  const steps = (
    await q.query<{ stage: Stage; avg_h: number | null; target_hours: number; waiting: number; line: string }>(
      `SELECT t.stage, ${LINE_SQL} AS line, st.target_hours,
              avg(extract(epoch FROM (t.completed_at - coalesce(t.assigned_at, t.entered_at))) / 3600) FILTER (WHERE t.completed_at >= $1 AND t.completed_at < $2)::float AS avg_h,
              count(*) FILTER (WHERE t.status = 'OPEN')::int AS waiting
         FROM tasks t JOIN applications a ON a.id = t.application_id JOIN service_targets st ON st.stage = t.stage ${LINE_JOIN}
        WHERE (t.completed_at >= $1 AND t.completed_at < $2) OR t.status = 'OPEN'
        GROUP BY 1, 2, 3`,
      [p.cur.from, end],
    )
  ).rows.filter((r) => inScope(r.line));
  // Queues per step across the rows above; the averages come from the completed tasks below.
  const stepAvg = new Map<string, { target: number; waiting: number }>();
  for (const r of steps) {
    const g = stepAvg.get(r.stage) ?? { target: r.target_hours, waiting: 0 };
    g.waiting += r.waiting;
    stepAvg.set(r.stage, g);
  }
  const done = (
    await q.query<{ stage: Stage; h: number; line: string }>(
      `SELECT t.stage, extract(epoch FROM (t.completed_at - coalesce(t.assigned_at, t.entered_at))) / 3600 AS h, ${LINE_SQL} AS line
         FROM tasks t JOIN applications a ON a.id = t.application_id ${LINE_JOIN}
        WHERE t.completed_at >= $1 AND t.completed_at < $2 AND t.stage = ANY($3::text[])`,
      [p.cur.from, end, [...stepAvg.keys()]],
    )
  ).rows.filter((r) => inScope(r.line));
  const attention: Attention[] = [];
  const over = [...stepAvg.entries()]
    .map(([stage, g]) => {
      const hs = done.filter((d) => d.stage === stage).map((d) => Number(d.h));
      return { stage, target: g.target, waiting: g.waiting, avg: avg(hs) };
    })
    .filter((s) => s.avg !== null && s.avg > s.target)
    .sort((a, b) => b.avg! / b.target - a.avg! / a.target);
  const h1 = (h: number) => (h >= 10 ? `${Math.round(h)}h` : `${(Math.round(h * 10) / 10).toString()}h`);
  for (const s of over.slice(0, 2)) {
    const name = STAGE_LABELS[s.stage as Stage] ?? s.stage;
    attention.push({
      title: `${name} is over target.`,
      detail: s.waiting ? `${s.waiting} request${s.waiting === 1 ? " is" : "s are"} waiting.` : "Nothing is waiting there now.",
      figure: `${h1(s.avg!)} vs ${h1(s.target)}`,
    });
  }
  if (attention.length < 2 && bookNow.pct !== null && bookPrev.pct !== null && bookNow.pct > bookPrev.pct + 0.005) {
    const share30 = bookNow.overdue ? bookNow.ageing[0] / bookNow.overdue : 0;
    attention.push({
      title: "Overdue rose.",
      detail: share30 >= 0.5 ? `Most of it is under 30 days (${short(bookNow.ageing[0])}).` : `${short(bookNow.ageing[2] + bookNow.ageing[3])} is over 60 days.`,
      figure: `${bookNow.pct.toFixed(2)}%`,
    });
  }
  const ch = pctChange(curKobo, prevKobo);
  if (attention.length < 2 && ch !== null && ch <= -10) {
    attention.push({ title: "Disbursement fell.", detail: `${short(curKobo)} against ${short(prevKobo)} in the same hours last ${p.kind === "WEEKLY" ? "week" : "week"}.`, figure: `${Math.round(ch)}%` });
  }

  return {
    scope,
    period: p,
    disbursed: { kobo: curKobo, count: countIn(p.cur), prevKobo, changePct: ch, trend, highestInTrend: curKobo > 0 && curKobo >= Math.max(...trend) },
    month: { kobo: monthKobo, targetKobo, pct: monthPct, businessDaysPct, onPace: monthPct === null ? null : monthPct + 0.5 >= businessDaysPct },
    approvals: { approved: appr(p.cur), declined: decl(p.cur), ratePct: rate(p.cur), prevRatePct: rate(p.prev) },
    timeToLog: { avgHours: avg(curHours), medianHours: median(curHours), count: curHours.length, prevAvgHours: avg(prevHours), within3BdPct: curHours.length ? (within3 / curHours.length) * 100 : null },
    collections: { dueKobo: colCur.due, collectedKobo: colCur.got, ratePct: colCur.rate, prevRatePct: colPrev.rate },
    book: {
      facilities: bookNow.n,
      outstandingKobo: bookNow.outstanding,
      overdueKobo: bookNow.overdue,
      overduePct: bookNow.pct,
      prevOverduePct: bookPrev.pct,
      ageing: ["1–30 days", "31–60 days", "61–90 days", "Over 90 days"].map((label, i) => ({ label, kobo: bookNow.ageing[i] })),
    },
    areas,
    topState: states[0] ? { name: states[0].name, kobo: states[0].kobo } : null,
    products,
    attention,
  };
}

// ─────────────────────────── wording ───────────────────────────

/** ₦162.7m, ₦1.92bn, ₦200bn, ₦5m, ₦950k, ₦0. */
export function short(kobo: number): string {
  const n = kobo / 100;
  const trim = (x: string) => x.replace(/\.0+$/, "");
  if (n >= 1e9) return `₦${trim((n / 1e9).toFixed(2))}bn`;
  if (n >= 1e6) return `₦${trim((n / 1e6).toFixed(1))}m`;
  if (n >= 1e3) return `₦${Math.round(n / 1e3)}k`;
  return `₦${Math.round(n)}`;
}
/** 2d 9h, 7h, 45m. */
export function dur(hours: number | null): string {
  if (hours === null) return "—";
  const mins = Math.round(hours * 60);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h`;
  return `${mins % 60}m`;
}
const pct1 = (x: number) => `${(Math.round(x * 10) / 10).toFixed(1)}%`;

/** The one-line headline, from rules on the figures only. */
export function headline(f: ExecFigures): string {
  const unit = f.period.kind === "WEEKLY" ? "week" : "day";
  const ch = f.disbursed.changePct;
  const first = !f.disbursed.kobo ? `A quiet ${unit}` : f.disbursed.highestInTrend && (ch === null || ch > 0) ? `A strong ${unit}` : ch !== null && ch <= -10 ? `A slower ${unit}` : `A steady ${unit}`;
  if (f.month.onPace === null) return `${first}.`;
  return f.month.onPace ? `${first}, on track for ${f.period.monthName}.` : `${first}, behind pace for ${f.period.monthName}.`;
}

/** The three points in the email's cover note. */
export function bullets(f: ExecFigures): { label: string; text: string }[] {
  const unit = f.period.kind === "WEEKLY" ? "week" : "day";
  const last = f.period.kind === "WEEKLY" ? "last week" : "the same day last week";
  const ch = f.disbursed.changePct;
  let growth = `${short(f.disbursed.kobo)} disbursed`;
  if (ch !== null) growth += `, ${ch >= 0 ? "up" : "down"} ${Math.abs(Math.round(ch))}% on ${last}`;
  if (f.disbursed.highestInTrend && (ch === null || ch > 0)) growth += ` and the highest in eight ${unit}s`;
  growth += ".";
  growth += f.month.targetKobo
    ? ` ${f.period.monthName} stands at ${short(f.month.kobo)}, ${Math.round(f.month.pct!)}% of the ${short(f.month.targetKobo)} target.`
    : ` ${f.period.monthName} stands at ${short(f.month.kobo)} so far.`;
  const out = [{ label: "Growth.", text: growth }];
  const c = f.collections;
  const b = f.book;
  if (c.ratePct !== null || b.facilities) {
    const parts: string[] = [];
    if (c.ratePct !== null) parts.push(`Collection rate ${pct1(c.ratePct)}`);
    if (b.overduePct !== null) {
      const mostly = b.overdueKobo && b.ageing[0].kobo / b.overdueKobo >= 0.5 ? ", mostly under 30 days" : "";
      parts.push(`overdue ${b.overduePct.toFixed(2)}% of a ${short(b.outstandingKobo)} book${b.overdueKobo ? mostly : ""}`);
    }
    out.push({ label: "Quality.", text: `${parts.join("; ")}.` });
  }
  if (f.attention[0]) out.push({ label: "Watch.", text: `${f.attention[0].title} ${f.attention[0].detail}`.trim() });
  return out;
}
