/**
 * Automation monitoring (ARAF 2.0, Phase 0): what Autopilot did, what failed, which facilities need a person,
 * how the integrations are behaving and where work is waiting. Read-only queries over recorded outcomes; nothing
 * here calls an external service.
 */
import type { Db } from "../db";
import { TERMINAL_STAGES } from "../domain/stages";

const DAY = 86_400_000;

export async function automationSummary(q: Db, now: Date, days = 7) {
  const since = new Date(now.getTime() - days * DAY);
  const j = (
    await q.query<{ succeeded: number; failed: number; dead: number; pending: number; running: number; retried: number; finished: number }>(
      `SELECT count(*) FILTER (WHERE status = 'SUCCEEDED' AND completed_at >= $1)::int AS succeeded,
              count(*) FILTER (WHERE status = 'FAILED')::int AS failed,
              count(*) FILTER (WHERE status = 'DEAD')::int AS dead,
              count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
              count(*) FILTER (WHERE status = 'RUNNING')::int AS running,
              count(*) FILTER (WHERE attempts > 1 AND updated_at >= $1)::int AS retried,
              count(*) FILTER (WHERE status IN ('SUCCEEDED','DEAD') AND completed_at >= $1)::int AS finished
         FROM autopilot_jobs`,
      [since],
    )
  ).rows[0];
  const attempts = (await q.query<{ failed: number; interrupted: number }>(
    "SELECT count(*) FILTER (WHERE outcome = 'FAILED')::int AS failed, count(*) FILTER (WHERE outcome = 'INTERRUPTED')::int AS interrupted FROM autopilot_job_attempts WHERE finished_at >= $1",
    [since],
  )).rows[0];
  const alerts = (await q.query<{ kind: string; n: number }>("SELECT kind, count(*)::int AS n FROM autopilot_alerts WHERE resolved_at IS NULL GROUP BY kind")).rows;
  const open = (k: string) => alerts.find((a) => a.kind === k)?.n ?? 0;
  // Manual intervention: facilities that needed an administrator because automation could not proceed, out of
  // facilities that moved in the period.
  const moved = (await q.query<{ n: number }>("SELECT count(DISTINCT application_id)::int AS n FROM facility_events WHERE occurred_at >= $1", [since])).rows[0].n;
  const intervened = (await q.query<{ n: number }>("SELECT count(DISTINCT application_id)::int AS n FROM autopilot_alerts WHERE raised_at >= $1 AND application_id IS NOT NULL", [since])).rows[0].n;
  const slaBreaches = (
    await q.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM tasks t JOIN service_targets st ON st.stage = t.stage JOIN applications a ON a.id = t.application_id
        WHERE t.status = 'OPEN' AND a.suspended_at IS NULL AND t.entered_at + make_interval(hours => st.target_hours) < $1`,
      [now],
    )
  ).rows[0].n;
  return {
    days,
    succeeded: j.succeeded,
    successRate: j.finished ? j.succeeded / j.finished : null,
    failedAttempts: attempts.failed,
    interrupted: attempts.interrupted,
    retried: j.retried,
    waitingRetry: j.failed,
    dead: j.dead,
    queued: j.pending + j.running,
    openAlerts: { dead: open("JOB_DEAD"), stalled: open("STALLED"), unassigned: open("UNASSIGNED") },
    manualInterventionRate: moved ? intervened / moved : null,
    facilitiesMoved: moved,
    slaBreaches,
  };
}

/** Integration health from recorded calls only (no live checks). */
export async function integrationHealth(q: Db, now: Date) {
  const since = new Date(now.getTime() - DAY);
  const peri = (await q.query<{ ok: number; total: number; fixture: number; last: Date | null }>(
    "SELECT count(*) FILTER (WHERE outcome = 'SUCCESS')::int AS ok, count(*)::int AS total, count(*) FILTER (WHERE source = 'FIXTURE')::int AS fixture, max(created_at) AS last FROM fi_api_calls WHERE created_at >= $1",
    [since],
  )).rows[0];
  const seed = (await q.query<{ ok: number; total: number; last: Date | null }>(
    "SELECT count(*) FILTER (WHERE status = 'COMPLETED')::int AS ok, count(*)::int AS total, max(created_at) AS last FROM credit_checks WHERE created_at >= $1",
    [since],
  )).rows[0];
  const mail = (await q.query<{ ok: number; total: number; last: Date | null }>(
    "SELECT count(*) FILTER (WHERE status = 'SENT')::int AS ok, count(*) FILTER (WHERE status IN ('SENT','FAILED','DEAD'))::int AS total, max(sent_at) AS last FROM notification_outbox WHERE created_at >= $1",
    [since],
  )).rows[0];
  const row = (name: string, r: { ok: number; total: number; last: Date | null }, note?: string) => ({ name, ok: r.ok, total: r.total, rate: r.total ? r.ok / r.total : null, last: r.last, note: note ?? null });
  return [
    row("Periculum statement analysis", peri, peri.fixture ? `${peri.fixture} call(s) used test data, not live Periculum` : undefined),
    row("SeedFi credit checks", seed),
    row("Email delivery", mail),
    { name: "Core Banking", ok: 0, total: 0, rate: null, last: null, note: "Not connected, by design. Operations books and pays in Core Banking." },
  ];
}

/** Where work waits: open tasks by stage, with the oldest and the count past the service target. */
export async function bottlenecks(q: Db, now: Date) {
  return (
    await q.query<{ stage: string; open: number; avg_hours: number; oldest_hours: number; over_target: number }>(
      `SELECT t.stage, count(*)::int AS open,
              round(avg(extract(epoch FROM ($1 - t.entered_at)) / 3600)::numeric, 1)::float AS avg_hours,
              round(max(extract(epoch FROM ($1 - t.entered_at)) / 3600)::numeric, 1)::float AS oldest_hours,
              count(*) FILTER (WHERE st.target_hours IS NOT NULL AND t.entered_at + make_interval(hours => st.target_hours) < $1)::int AS over_target
         FROM tasks t JOIN applications a ON a.id = t.application_id LEFT JOIN service_targets st ON st.stage = t.stage
        WHERE t.status = 'OPEN' AND a.suspended_at IS NULL AND NOT (a.stage = ANY($2::text[]))
        GROUP BY t.stage ORDER BY avg_hours DESC LIMIT 8`,
      [now, TERMINAL_STAGES as readonly string[] as string[]],
    )
  ).rows;
}

export async function openAlerts(q: Db) {
  return (
    await q.query<{ id: string; kind: string; message: string; raised_at: Date; stage: string | null; application_id: string | null; ref: string | null; job_id: string | null }>(
      `SELECT al.id, al.kind, al.message, al.raised_at, al.stage, al.application_id, a.ref, al.job_id
         FROM autopilot_alerts al LEFT JOIN applications a ON a.id = al.application_id
        WHERE al.resolved_at IS NULL ORDER BY al.raised_at LIMIT 100`,
    )
  ).rows;
}

export async function recentJobs(q: Db, status: string, limit = 100) {
  return (
    await q.query<{ id: string; kind: string; status: string; attempts: number; max_attempts: number; last_error: string | null; next_run_at: Date; updated_at: Date; ref: string | null; application_id: string | null }>(
      `SELECT j.id, j.kind, j.status, j.attempts, j.max_attempts, j.last_error, j.next_run_at, j.updated_at, a.ref, j.application_id
         FROM autopilot_jobs j LEFT JOIN applications a ON a.id = j.application_id
        WHERE ($1 = '' OR j.status = $1) ORDER BY CASE j.status WHEN 'DEAD' THEN 0 WHEN 'FAILED' THEN 1 WHEN 'RUNNING' THEN 2 WHEN 'PENDING' THEN 3 ELSE 4 END, j.updated_at DESC LIMIT $2`,
      [status, limit],
    )
  ).rows;
}
