/**
 * ARAF Autopilot: the background orchestration engine (ARAF 2.0, Phase 0).
 *
 * How it works
 *  1. Domain code records what happened to a facility with `emitFacilityEvent(tx, …)`, inside the same transaction
 *     as the change. A rolled-back change therefore never triggers automation.
 *  2. `runAutopilot()` (called by the worker) dispatches new events to the handlers subscribed to them by creating
 *     jobs. A job's idempotency key is unique: dispatching the same event twice, or two workers dispatching it at
 *     once, still creates one job.
 *  3. Due jobs are claimed with SKIP LOCKED under a lease, run, and their outcome recorded (one attempt row each).
 *     Failures retry with exponential backoff up to the job's limit; a job that still fails becomes DEAD and an
 *     alert is raised for the responsible officers. A worker that dies mid-job leaves an expired lease; the job is
 *     then counted as interrupted and retried.
 *  4. A sweep flags facilities that have no owner and no automated task (stalled) or an open task with nobody
 *     assigned, so no facility is ever left in an unidentified state. Alerts clear themselves when the facility
 *     has an owner again.
 *
 * Handlers must be idempotent: running one twice for the same job must not create a second approval, document,
 * package or facility. They receive the job (with its idempotency key) and return a small JSON result.
 */
import type { Db, Tx } from "../db";
import { db, withTx } from "../db";
import { systemCtx, type Ctx } from "../context";
import { audit } from "../audit";
import { forbidden, invalid, notFound } from "../errors";
import { holdsRole } from "../domain/access";
import { notifyRoleHolders } from "../domain/notifications";
import { STAGE_LABELS, TERMINAL_STAGES, type Stage } from "../domain/stages";

export const LEASE_MS = 5 * 60_000;
export const STALL_GRACE_MS = 15 * 60_000;

export interface AutopilotJob {
  id: string;
  kind: string;
  application_id: string | null;
  idempotency_key: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

export interface JobHandler {
  kind: string;
  /** Short description shown on the monitoring page. */
  label: string;
  maxAttempts?: number;
  /** Roles told when the job fails after its retries. Defaults to Super Admin. */
  ownerRoles?: readonly string[];
  run(ctx: Ctx, job: AutopilotJob): Promise<Record<string, unknown> | void>;
}

export interface Subscription {
  event: string;
  kind: string;
  /** Delay before the job runs (e.g. a grace period). */
  delayMs?: number;
  /** Return false to skip this event. */
  when?: (e: FacilityEvent) => boolean;
}

export interface FacilityEvent {
  id: string;
  application_id: string;
  event: string;
  stage: string | null;
  payload: Record<string, unknown>;
  occurred_at: Date;
}

const handlers = new Map<string, JobHandler>();
const subscriptions: Subscription[] = [];

export function registerHandler(h: JobHandler, subs: Omit<Subscription, "kind">[] = []) {
  handlers.set(h.kind, h);
  for (const s of subs) if (!subscriptions.some((x) => x.event === s.event && x.kind === h.kind)) subscriptions.push({ ...s, kind: h.kind });
}
export const handlerFor = (kind: string) => handlers.get(kind);
export const registeredHandlers = () => [...handlers.values()];

/** Exponential backoff: 1, 2, 4, 8 … minutes, capped at one hour. */
export function retryDelayMs(attempts: number) {
  return Math.min(2 ** Math.max(0, attempts - 1), 60) * 60_000;
}

/* ---------------------------------------------------------------- events and jobs */

export async function emitFacilityEvent(tx: Tx, e: { applicationId: string; event: string; stage?: string | null; payload?: Record<string, unknown>; dedupeKey?: string; at: Date }) {
  await tx.query(
    `INSERT INTO facility_events (application_id, event, stage, payload, dedupe_key, occurred_at) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [e.applicationId, e.event, e.stage ?? null, JSON.stringify(e.payload ?? {}), e.dedupeKey ?? null, e.at],
  );
}

/** Creates a job unless one with the same idempotency key already exists. Returns the job id either way. */
export async function enqueueJob(q: Db, j: { kind: string; applicationId?: string | null; key: string; payload?: Record<string, unknown>; runAt: Date; sourceEventId?: string | null; maxAttempts?: number }) {
  const h = handlers.get(j.kind);
  const max = j.maxAttempts ?? h?.maxAttempts ?? 5;
  const r = await q.query<{ id: string }>(
    `INSERT INTO autopilot_jobs (kind, application_id, idempotency_key, payload, max_attempts, next_run_at, source_event_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [j.kind, j.applicationId ?? null, j.key, JSON.stringify(j.payload ?? {}), max, j.runAt, j.sourceEventId ?? null],
  );
  return r.rows[0]?.id ?? (await q.query<{ id: string }>("SELECT id FROM autopilot_jobs WHERE idempotency_key = $1", [j.key])).rows[0].id;
}

/** Turns undispatched events into jobs for their subscribers. Safe to run on several workers. */
export async function dispatchEvents(now: Date, limit = 200) {
  return withTx(async (tx) => {
    const events = (
      await tx.query<FacilityEvent>(
        "SELECT id, application_id, event, stage, payload, occurred_at FROM facility_events WHERE dispatched_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED",
        [limit],
      )
    ).rows;
    let jobs = 0;
    for (const e of events) {
      for (const s of subscriptions.filter((x) => x.event === e.event && (!x.when || x.when(e)))) {
        await enqueueJob(tx, { kind: s.kind, applicationId: e.application_id, key: `${s.kind}:event:${e.id}`, payload: { event: e.event, stage: e.stage, ...e.payload }, runAt: new Date(now.getTime() + (s.delayMs ?? 0)), sourceEventId: e.id });
        jobs++;
      }
      await tx.query("UPDATE facility_events SET dispatched_at = $2 WHERE id = $1", [e.id, now]);
    }
    return { events: events.length, jobs };
  });
}

/** Jobs whose worker died (lease expired) are recorded as interrupted and become due for a retry. */
async function recoverExpiredLeases(now: Date) {
  const stuck = (
    await db.query<{ id: string; attempts: number; max_attempts: number; lease_until: Date }>(
      "SELECT id, attempts, max_attempts, lease_until FROM autopilot_jobs WHERE status = 'RUNNING' AND lease_until < $1 LIMIT 100",
      [now],
    )
  ).rows;
  for (const j of stuck) {
    await withTx(async (tx) => {
      const upd = await tx.query("UPDATE autopilot_jobs SET status = 'FAILED', lease_until = NULL, last_error = 'Worker interrupted; retrying.', next_run_at = $2, updated_at = $2 WHERE id = $1 AND status = 'RUNNING' AND lease_until < $2", [j.id, now]);
      if (!upd.rowCount) return;
      await tx.query(
        "INSERT INTO autopilot_job_attempts (job_id, attempt, started_at, finished_at, outcome, error) VALUES ($1,$2,$3,$4,'INTERRUPTED','Worker interrupted') ON CONFLICT (job_id, attempt) DO NOTHING",
        [j.id, j.attempts, new Date(j.lease_until.getTime() - LEASE_MS), now],
      );
    });
  }
  return stuck.length;
}

async function claim(now: Date, limit: number) {
  return withTx(async (tx) =>
    (
      await tx.query<AutopilotJob>(
        `UPDATE autopilot_jobs SET status = 'RUNNING', attempts = attempts + 1, lease_until = $2, updated_at = $1
          WHERE id IN (SELECT id FROM autopilot_jobs WHERE status IN ('PENDING','FAILED') AND next_run_at <= $1 ORDER BY next_run_at LIMIT $3 FOR UPDATE SKIP LOCKED)
          RETURNING id, kind, application_id, idempotency_key, payload, attempts, max_attempts`,
        [now, new Date(now.getTime() + LEASE_MS), limit],
      )
    ).rows,
  );
}

async function finishSuccess(job: AutopilotJob, started: Date, now: Date, result: Record<string, unknown>) {
  await withTx(async (tx) => {
    const upd = await tx.query("UPDATE autopilot_jobs SET status = 'SUCCEEDED', result = $2, lease_until = NULL, last_error = NULL, completed_at = $3, updated_at = $3 WHERE id = $1 AND status = 'RUNNING'", [job.id, JSON.stringify(result), now]);
    if (!upd.rowCount) return; // the lease expired and another worker took over; its outcome stands
    await tx.query("INSERT INTO autopilot_job_attempts (job_id, attempt, started_at, finished_at, outcome, result) VALUES ($1,$2,$3,$4,'SUCCEEDED',$5) ON CONFLICT (job_id, attempt) DO NOTHING", [job.id, job.attempts, started, now, JSON.stringify(result)]);
    await tx.query("UPDATE autopilot_alerts SET resolved_at = $2, resolution = 'Job succeeded' WHERE job_id = $1 AND resolved_at IS NULL", [job.id, now]);
  });
}

async function finishFailure(job: AutopilotJob, started: Date, now: Date, err: unknown) {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
  const dead = job.attempts >= job.max_attempts;
  const h = handlers.get(job.kind);
  await withTx(async (tx) => {
    const upd = await tx.query(
      "UPDATE autopilot_jobs SET status = $2::text, last_error = $3, lease_until = NULL, next_run_at = $4, updated_at = $5::timestamptz, completed_at = CASE WHEN $2::text = 'DEAD' THEN $5::timestamptz ELSE NULL END WHERE id = $1 AND status = 'RUNNING'",
      [job.id, dead ? "DEAD" : "FAILED", message, new Date(now.getTime() + retryDelayMs(job.attempts)), now],
    );
    if (!upd.rowCount) return;
    await tx.query("INSERT INTO autopilot_job_attempts (job_id, attempt, started_at, finished_at, outcome, error) VALUES ($1,$2,$3,$4,'FAILED',$5) ON CONFLICT (job_id, attempt) DO NOTHING", [job.id, job.attempts, started, now, message]);
    const ctx = systemCtx(now);
    await audit(tx, ctx, { action: dead ? "AUTOPILOT_JOB_DEAD" : "AUTOPILOT_JOB_FAILED", applicationId: job.application_id, details: { jobId: job.id, kind: job.kind, attempt: job.attempts, maxAttempts: job.max_attempts, error: message.slice(0, 300) } });
    if (dead) {
      await raiseAlert(tx, now, { kind: "JOB_DEAD", applicationId: job.application_id, jobId: job.id, message: `${h?.label ?? job.kind} failed ${job.attempts} time(s): ${message.slice(0, 200)}`, dedupeKey: `JOB_DEAD:${job.id}:${job.attempts}`, roles: h?.ownerRoles ?? ["SUPER_ADMIN"] });
    }
  });
}

/** Runs due jobs. Each runs outside any shared transaction so one failure never undoes another's work. */
export async function runJobs(now: Date, limit = 20) {
  const interrupted = await recoverExpiredLeases(now);
  const jobs = await claim(now, limit);
  let succeeded = 0;
  let failed = 0;
  for (const job of jobs) {
    const started = new Date(now.getTime());
    const h = handlers.get(job.kind);
    try {
      if (!h) throw new Error(`No handler is registered for ${job.kind}.`);
      const result = (await h.run(systemCtx(now), job)) ?? {};
      await finishSuccess(job, started, now, result);
      succeeded++;
    } catch (e) {
      await finishFailure(job, started, now, e);
      failed++;
    }
  }
  return { claimed: jobs.length, succeeded, failed, interrupted };
}

/* ---------------------------------------------------------------- alerts and stalls */

export async function raiseAlert(q: Db, now: Date, a: { kind: "JOB_DEAD" | "STALLED" | "UNASSIGNED" | "AUDIT_CHAIN"; applicationId: string | null; jobId?: string | null; stage?: string | null; message: string; dedupeKey: string; roles: readonly string[] }) {
  const ins = await q.query<{ id: string }>(
    `INSERT INTO autopilot_alerts (kind, application_id, job_id, stage, message, dedupe_key, raised_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [a.kind, a.applicationId, a.jobId ?? null, a.stage ?? null, a.message, a.dedupeKey, now],
  );
  if (!ins.rowCount) return false;
  const title = a.kind === "JOB_DEAD" ? "An automated task needs attention" : a.kind === "STALLED" ? "A facility has no owner" : a.kind === "AUDIT_CHAIN" ? "Audit trail integrity check failed" : "A facility task is unassigned";
  await notifyRoleHolders(q, now, a.roles, { kind: `AUTOPILOT_${a.kind}`, title, body: a.message, applicationId: a.applicationId, link: "/admin/automation", dedupeKey: `autopilot:${ins.rows[0].id}` });
  return true;
}

/**
 * Flags facilities that are past the draft, not finished, not suspended, and have either no open task and no
 * active automated task (stalled), or an open task with nobody assigned. Alerts clear when the facility has an
 * owner again. Draft and terminal facilities are never flagged.
 */
export async function sweepStalledFacilities(now: Date) {
  const cutoff = new Date(now.getTime() - STALL_GRACE_MS);
  const terminal = TERMINAL_STAGES as readonly string[];
  const rows = (
    await db.query<{ id: string; ref: string; stage: string; open_tasks: number; unassigned: number }>(
      `SELECT a.id, a.ref, a.stage,
              (SELECT count(*) FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN')::int AS open_tasks,
              (SELECT count(*) FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN' AND t.assignee_id IS NULL)::int AS unassigned
         FROM applications a
        WHERE a.stage <> 'DRAFT' AND NOT (a.stage = ANY($1::text[])) AND a.suspended_at IS NULL AND a.updated_at < $2
          AND NOT EXISTS (SELECT 1 FROM autopilot_jobs j WHERE j.application_id = a.id AND j.status IN ('PENDING','RUNNING','FAILED'))
          AND (NOT EXISTS (SELECT 1 FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN')
               OR EXISTS (SELECT 1 FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN' AND t.assignee_id IS NULL))
        LIMIT 200`,
      [terminal as string[], cutoff],
    )
  ).rows;
  let raised = 0;
  for (const r of rows) {
    const stalled = r.open_tasks === 0;
    const kind = stalled ? "STALLED" : "UNASSIGNED";
    const where = STAGE_LABELS[r.stage as Stage] ?? r.stage;
    const message = stalled ? `${r.ref} is at ${where} with no owner and no automated task.` : `${r.ref} has a task at ${where} with nobody assigned.`;
    const created = await withTx(async (tx) => {
      const ok = await raiseAlert(tx, now, { kind, applicationId: r.id, stage: r.stage, message, dedupeKey: `${kind}:${r.id}:${r.stage}`, roles: ["SUPER_ADMIN"] });
      if (ok) await audit(tx, systemCtx(now), { action: "FACILITY_STALLED", applicationId: r.id, stage: r.stage, details: { kind } });
      return ok;
    });
    if (created) raised++;
  }
  // Self-resolve: the facility has an assigned open task, has finished, or was suspended.
  const resolved = await db.query(
    `UPDATE autopilot_alerts al SET resolved_at = $1, resolution = 'Facility has an owner again'
       FROM applications a
      WHERE al.application_id = a.id AND al.resolved_at IS NULL AND al.kind IN ('STALLED','UNASSIGNED')
        AND (a.stage = ANY($2::text[]) OR a.suspended_at IS NOT NULL OR a.stage <> al.stage
             OR (EXISTS (SELECT 1 FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN')
                 AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN' AND t.assignee_id IS NULL)))`,
    [now, terminal as string[]],
  );
  return { flagged: raised, resolved: resolved.rowCount ?? 0 };
}

/** One worker tick: dispatch events, run due jobs, sweep for stalls. */
export async function runAutopilot(now = new Date()) {
  const dispatched = await dispatchEvents(now);
  const jobs = await runJobs(now);
  const stalls = await sweepStalledFacilities(now);
  return { ...dispatched, ...jobs, ...stalls };
}

/* ---------------------------------------------------------------- administrator recovery */

async function requireAdmin(q: Db, ctx: Ctx) {
  if (!ctx.actor || !(await holdsRole(q, ctx.actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can recover automated tasks.");
}

/** Gives a failed or dead job three more attempts, now. The job keeps its idempotency key and history. */
export async function retryJob(ctx: Ctx, jobId: string, reason: string) {
  const why = (reason ?? "").trim();
  if (why.length < 5) throw invalid("Give the reason for restarting this task.", { reason: "Reason required." });
  return withTx(async (tx) => {
    await requireAdmin(tx, ctx);
    const j = (await tx.query<{ status: string; attempts: number; application_id: string | null; kind: string }>("SELECT status, attempts, application_id, kind FROM autopilot_jobs WHERE id = $1 FOR UPDATE", [jobId])).rows[0];
    if (!j) throw notFound();
    if (!["FAILED", "DEAD", "CANCELLED"].includes(j.status)) throw invalid("Only a failed, dead or cancelled task can be restarted.");
    await tx.query("UPDATE autopilot_jobs SET status = 'PENDING', next_run_at = $2, max_attempts = LEAST(50, attempts + 3), completed_at = NULL, updated_at = $2 WHERE id = $1", [jobId, ctx.now]);
    await tx.query("UPDATE autopilot_alerts SET resolved_at = $2, resolved_by = $3, resolution = $4 WHERE job_id = $1 AND resolved_at IS NULL", [jobId, ctx.now, ctx.actor!.staffId, `Restarted: ${why}`]);
    await audit(tx, ctx, { action: "AUTOPILOT_JOB_RETRIED", actorRole: "SUPER_ADMIN", applicationId: j.application_id, reason: why, details: { jobId, kind: j.kind, previousStatus: j.status, attempts: j.attempts } });
  });
}

/** Stops a job that should not run again (for example a facility was withdrawn). History is kept. */
export async function cancelJob(ctx: Ctx, jobId: string, reason: string) {
  const why = (reason ?? "").trim();
  if (why.length < 5) throw invalid("Give the reason for cancelling this task.", { reason: "Reason required." });
  return withTx(async (tx) => {
    await requireAdmin(tx, ctx);
    const upd = await tx.query<{ application_id: string | null; kind: string }>("UPDATE autopilot_jobs SET status = 'CANCELLED', completed_at = $2, updated_at = $2 WHERE id = $1 AND status IN ('PENDING','FAILED','DEAD') RETURNING application_id, kind", [jobId, ctx.now]);
    if (!upd.rowCount) throw invalid("Only a pending, failed or dead task can be cancelled.");
    await tx.query("UPDATE autopilot_alerts SET resolved_at = $2, resolved_by = $3, resolution = $4 WHERE job_id = $1 AND resolved_at IS NULL", [jobId, ctx.now, ctx.actor!.staffId, `Cancelled: ${why}`]);
    await audit(tx, ctx, { action: "AUTOPILOT_JOB_CANCELLED", actorRole: "SUPER_ADMIN", applicationId: upd.rows[0].application_id, reason: why, details: { jobId, kind: upd.rows[0].kind } });
  });
}

/** An administrator closes an alert after dealing with it (for example after reassigning the facility). */
export async function resolveAlert(ctx: Ctx, alertId: string, note: string) {
  const why = (note ?? "").trim();
  if (why.length < 5) throw invalid("Say how the alert was dealt with.", { note: "Note required." });
  return withTx(async (tx) => {
    await requireAdmin(tx, ctx);
    const upd = await tx.query("UPDATE autopilot_alerts SET resolved_at = $2, resolved_by = $3, resolution = $4 WHERE id = $1 AND resolved_at IS NULL", [alertId, ctx.now, ctx.actor!.staffId, why]);
    if (!upd.rowCount) throw invalid("This alert is already resolved.");
    await audit(tx, ctx, { action: "AUTOPILOT_ALERT_RESOLVED", actorRole: "SUPER_ADMIN", reason: why, details: { alertId } });
  });
}
