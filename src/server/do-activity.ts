import type { Db } from "./db";
import { forbidden } from "./errors";
import { CX_ACTIVITY_ROLES } from "./cx-activity";
import { holdsRole } from "./domain/access";
import { addDaysToDateString, fromLagos, lagosDate } from "./time";

export const DO_ACTIVITY_ROLES = CX_ACTIVITY_ROLES;
export const DO_ROLES = ["DISBURSEMENT_OFFICER_1", "DISBURSEMENT_OFFICER_2", "PRE_DISBURSEMENT_OFFICER"] as const;
export const DO_ACTIONS = [
  "OKAY",
  "SEND_FOR_CORRECTION",
  "RETURN",
  "APPROVE_DISBURSEMENT",
  "CLEAR_PACK",
  "VERIFY_DOCUMENTS",
  "RESUBMIT",
  "BOOK_FACILITY",
  "INITIATE_BOOKING",
  "APPROVE_BOOKING",
  "APPROVE",
  "DISBURSED",
  "RECONCILE_PAYMENT",
  "COMPLETE_PROCESS",
] as const;

export type DoActivityOutcome = "positive" | "corrections" | "declined";
const CORRECTIONS = ["RETURN", "SEND_FOR_CORRECTION", "REQUEST_INITIATOR", "RETURN_TO_UH"];
const DECLINES = ["REJECT"];
const PROGRESS = ["OKAY", "APPROVE_DISBURSEMENT", "CLEAR_PACK", "VERIFY_DOCUMENTS", "RESUBMIT", "BOOK_FACILITY", "INITIATE_BOOKING", "APPROVE_BOOKING", "APPROVE", "DISBURSED", "RECONCILE_PAYMENT", "COMPLETE_PROCESS"];

export interface DoActivityFilter {
  from?: string | null;
  to?: string | null;
  officer?: string | null;
  action?: string | null;
  outcome?: DoActivityOutcome | null;
}

export interface DoActivityRow {
  decision_id: string;
  application_id: string;
  ref: string;
  customer_name: string | null;
  product_label: string | null;
  product_code: string | null;
  stage: string;
  action: string;
  reason: string | null;
  officer_id: string;
  officer_name: string;
  officer_email: string;
  actor_role: string;
  decided_at: Date;
  task_entered_at: Date;
  turnaround_ms: string;
  invalidated_at: Date | null;
}

export interface DoOfficerSummary {
  officer_id: string;
  officer_name: string;
  officer_email: string;
  roles: string;
  total: number;
  actions: number;
  positive: number;
  corrections: number;
  declines: number;
  avg_hours: string | null;
}

export interface DoOpenTask {
  task_id: string;
  application_id: string;
  ref: string;
  customer_name: string | null;
  product_label: string | null;
  product_code: string | null;
  stage: string;
  assignee_role: string;
  assignee_name: string | null;
  entered_at: Date;
}

export interface DoStageTat {
  stage: string;
  reviews: number;
  avg_hours: string | null;
  max_hours: string | null;
}

export interface DoActivity {
  rows: DoActivityRow[];
  officers: DoOfficerSummary[];
  officerOptions: { id: string; name: string }[];
  openTasks: DoOpenTask[];
  stageTat: DoStageTat[];
  summary: {
    total: number;
    actions: number;
    positive: number;
    corrections: number;
    declines: number;
    officers: number;
    open_now: number;
    avg_hours: string | null;
  };
  from: string;
  to: string;
}

export async function doActivityAccess(q: Db, staffId: string): Promise<boolean> {
  const held = await Promise.all(DO_ACTIVITY_ROLES.map((r) => holdsRole(q, staffId, r)));
  return held.some(Boolean);
}

export async function requireDoActivityAccess(q: Db, staffId: string): Promise<void> {
  if (!(await doActivityAccess(q, staffId))) throw forbidden("Only credit leads, the Merchant Officer Head, the CX Group Head or the Super Admin can see disbursement officer activity.");
}

function dateBounds(filter: DoActivityFilter, now: Date) {
  const today = lagosDate(now);
  const to = filter.to && /^\d{4}-\d{2}-\d{2}$/.test(filter.to) ? filter.to : today;
  const from = filter.from && /^\d{4}-\d{2}-\d{2}$/.test(filter.from) ? filter.from : addDaysToDateString(to, -29);
  const fromParts = from.split("-").map(Number);
  const afterTo = addDaysToDateString(to, 1).split("-").map(Number);
  return { from, to, start: fromLagos(fromParts[0], fromParts[1], fromParts[2]), end: fromLagos(afterTo[0], afterTo[1], afterTo[2]) };
}

export async function disbursementOfficerActivity(q: Db, filter: DoActivityFilter = {}, now = new Date()): Promise<DoActivity> {
  const { from, to, start, end } = dateBounds(filter, now);
  const where = [`d.actor_role = ANY($3::text[])`, `d.created_at >= $1`, `d.created_at < $2`];
  const params: unknown[] = [start, end, [...DO_ROLES]];
  if (filter.officer) {
    params.push(filter.officer);
    where.push(`d.actor_id = $${params.length}`);
  }
  if (filter.action && (DO_ACTIONS as readonly string[]).includes(filter.action)) {
    params.push(filter.action);
    where.push(`d.action = $${params.length}`);
  }
  if (filter.outcome === "positive" || filter.outcome === "corrections" || filter.outcome === "declined") {
    const actions = filter.outcome === "corrections" ? CORRECTIONS : filter.outcome === "declined" ? DECLINES : PROGRESS;
    params.push(actions);
    where.push(`d.action = ANY($${params.length}::text[])`);
  }
  const clause = where.join(" AND ");

  const rows = (
    await q.query<DoActivityRow>(
      `SELECT d.id AS decision_id, d.application_id, a.ref, a.customer_name, a.product_label, a.product_code,
              d.stage, d.action, d.reason, d.actor_id AS officer_id, s.full_name AS officer_name, s.email AS officer_email,
              d.actor_role, d.created_at AS decided_at, t.entered_at AS task_entered_at,
              (extract(epoch FROM (d.created_at - t.entered_at)) * 1000)::text AS turnaround_ms, d.invalidated_at
         FROM decisions d
         JOIN applications a ON a.id = d.application_id
         JOIN staff s ON s.id = d.actor_id
         JOIN tasks t ON t.id = d.task_id
        WHERE ${clause}
        ORDER BY d.created_at DESC, d.seq DESC
        LIMIT 2000`,
      params,
    )
  ).rows;

  const officers = (
    await q.query<DoOfficerSummary>(
      `SELECT d.actor_id AS officer_id, s.full_name AS officer_name, s.email AS officer_email,
              string_agg(DISTINCT d.actor_role, ', ') AS roles,
              count(DISTINCT d.application_id)::int AS total, count(*)::int AS actions,
              count(DISTINCT d.application_id) FILTER (WHERE d.action = ANY($${params.length + 1}::text[]))::int AS positive,
              count(DISTINCT d.application_id) FILTER (WHERE d.action = ANY($${params.length + 2}::text[]))::int AS corrections,
              count(DISTINCT d.application_id) FILTER (WHERE d.action = ANY($${params.length + 3}::text[]))::int AS declines,
              round(avg(extract(epoch FROM (d.created_at - t.entered_at)) / 3600)::numeric, 1)::text AS avg_hours
         FROM decisions d JOIN staff s ON s.id = d.actor_id JOIN tasks t ON t.id = d.task_id
        WHERE ${clause}
        GROUP BY d.actor_id, s.full_name, s.email ORDER BY s.full_name`,
      [...params, PROGRESS, CORRECTIONS, DECLINES],
    )
  ).rows;

  const officerOptions = (
    await q.query<{ id: string; name: string }>(
      `SELECT DISTINCT d.actor_id AS id, s.full_name AS name FROM decisions d JOIN staff s ON s.id = d.actor_id
        WHERE d.actor_role = ANY($3::text[]) AND d.created_at >= $1 AND d.created_at < $2 ORDER BY s.full_name`,
      [start, end, [...DO_ROLES]],
    )
  ).rows;

  const openTasks = (
    await q.query<DoOpenTask>(
      `SELECT t.id AS task_id, t.application_id, a.ref, a.customer_name, a.product_label, a.product_code, t.stage,
              t.assignee_role, s.full_name AS assignee_name, t.entered_at
         FROM tasks t JOIN applications a ON a.id = t.application_id LEFT JOIN staff s ON s.id = t.assignee_id
        WHERE t.status = 'OPEN' AND t.assignee_role = ANY($1::text[])
        ORDER BY t.entered_at LIMIT 200`,
      [[...DO_ROLES]],
    )
  ).rows;

  const doStages = ["PRE_DISBURSEMENT_REVIEW", "DISBURSEMENT_CHECK", "INITIAL_DISBURSEMENT_APPROVAL", "PDO_REVIEW", "FINAL_BOOKING_INITIATION", "FINAL_BOOKING_APPROVAL", "DISBURSEMENT_CONFIRMATION", "DISBURSEMENT_CLOSURE", "DISBURSEMENT_CORRECTION", "DISBURSEMENT_BOOKING", "COMPLETION"];
  const stageTat = (
    await q.query<DoStageTat>(
      `SELECT t.stage, count(*)::int AS reviews,
              round(avg(extract(epoch FROM (t.completed_at - t.entered_at)) / 3600)::numeric, 1)::text AS avg_hours,
              round(max(extract(epoch FROM (t.completed_at - t.entered_at)) / 3600)::numeric, 1)::text AS max_hours
         FROM tasks t JOIN applications a ON a.id = t.application_id
        WHERE t.status = 'COMPLETED' AND t.completed_at >= $1 AND t.completed_at < $2 AND t.stage = ANY($3::text[])
        GROUP BY t.stage ORDER BY array_position($3::text[], t.stage)`,
      [start, end, doStages],
    )
  ).rows;

  const distinct = (pred?: (r: DoActivityRow) => boolean) => new Set(rows.filter(pred ?? (() => true)).map((r) => r.application_id)).size;
  const turnarounds = rows.map((r) => Number(r.turnaround_ms)).filter((n) => Number.isFinite(n) && n >= 0);
  const avgHours = turnarounds.length ? (turnarounds.reduce((a, b) => a + b, 0) / turnarounds.length / 3_600_000).toFixed(1) : null;
  return {
    rows,
    officers,
    officerOptions,
    openTasks,
    stageTat,
    summary: {
      total: distinct(),
      actions: rows.length,
      positive: distinct((r) => PROGRESS.includes(r.action)),
      corrections: distinct((r) => CORRECTIONS.includes(r.action)),
      declines: distinct((r) => DECLINES.includes(r.action)),
      officers: new Set(rows.map((r) => r.officer_id)).size,
      open_now: openTasks.length,
      avg_hours: avgHours,
    },
    from,
    to,
  };
}

function csvCell(v: string | number | null): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function doActivityCsv(data: DoActivity): string {
  const header = ["Reference", "Customer", "Product", "Stage", "Officer", "Email", "Role", "Action", "Reason", "Decided (Lagos)", "Turnaround (hours)", "Invalidated"];
  const lines = data.rows.map((r) => [
    r.ref,
    r.customer_name ?? "",
    r.product_label ?? r.product_code ?? "",
    r.stage,
    r.officer_name,
    r.officer_email,
    r.actor_role,
    r.action,
    r.reason ?? "",
    lagosDate(r.decided_at),
    (Number(r.turnaround_ms) / 3_600_000).toFixed(1),
    r.invalidated_at ? "Yes" : "No",
  ]);
  return "\ufeff" + [header, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
