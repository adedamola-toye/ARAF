import Link from "next/link";
import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { automationSummary, bottlenecks, integrationHealth, openAlerts, recentJobs } from "@/server/autopilot/monitoring";
import { handlerFor } from "@/server/autopilot";
import { registerAutopilotHandlers } from "@/server/autopilot/handlers";
import { STAGE_LABELS, type Stage } from "@/server/domain/stages";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { AlertResolve, JobRecovery } from "./RecoveryForms";

export const metadata = { title: "Automation monitoring" };

const pct = (v: number | null) => (v === null ? "—" : `${(v * 100).toFixed(v >= 0.995 || v === 0 ? 0 : 1)}%`);
const STATUS_BADGE: Record<string, string> = { SUCCEEDED: "badge-green", DEAD: "badge-red", FAILED: "badge-red", RUNNING: "badge-yellow", PENDING: "", CANCELLED: "" };
const ALERT_LABEL: Record<string, string> = { JOB_DEAD: "Automated task failed", STALLED: "No owner", UNASSIGNED: "Unassigned task" };

export default async function Automation({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireSuperAdmin();
  registerAutopilotHandlers();
  const status = (await searchParams).status ?? "";
  const now = new Date();
  const [sum, health, slow, alerts, jobs] = await Promise.all([automationSummary(db, now), integrationHealth(db, now), bottlenecks(db, now), openAlerts(db), recentJobs(db, status)]);
  const alertTotal = sum.openAlerts.dead + sum.openAlerts.stalled + sum.openAlerts.unassigned;
  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Automation monitoring"
        intro={`What ARAF Autopilot did in the last ${sum.days} days, what needs a person, and where work is waiting. Figures come from recorded outcomes only.`}
      />
      <div className="metric-grid" style={{ marginBottom: 16 }}>
        <div className="metric"><div className="k">Automated tasks completed</div><div className="v">{sum.succeeded.toLocaleString()}</div></div>
        <div className="metric"><div className="k">Success rate</div><div className="v">{pct(sum.successRate)}</div></div>
        <div className="metric"><div className="k">Failed attempts · retried</div><div className="v">{sum.failedAttempts} · {sum.retried}</div></div>
        <div className="metric"><div className="k">Needs a person</div><div className="v" style={{ color: alertTotal ? "var(--danger)" : undefined }}>{alertTotal}</div></div>
        <div className="metric"><div className="k">Manual intervention rate</div><div className="v">{pct(sum.manualInterventionRate)}</div><div className="small muted">{sum.facilitiesMoved} facilities moved</div></div>
        <div className="metric"><div className="k">Tasks past service time</div><div className="v">{sum.slaBreaches}</div></div>
      </div>

      <section className="card" aria-labelledby="h-alerts" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2 id="h-alerts">Needs a person ({alerts.length})</h2></div>
        {alerts.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Raised</th><th>Type</th><th>Facility</th><th>What happened</th><th /></tr></thead>
              <tbody>
                {alerts.map((a) => (
                  <tr key={a.id}>
                    <td className="small nowrap">{formatLagos(a.raised_at)}</td>
                    <td><span className="badge badge-red">{ALERT_LABEL[a.kind] ?? a.kind}</span></td>
                    <td className="mono small">{a.application_id ? <Link href={`/requests/${a.application_id}`}>{a.ref}</Link> : "—"}</td>
                    <td className="small">{a.message}{a.kind !== "JOB_DEAD" && <div className="muted">Reassign it from <Link href="/admin/exceptions">Routing exceptions</Link>; the alert clears itself once the facility has an owner.</div>}</td>
                    <td><AlertResolve alertId={a.id} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Nothing needs a person. Every facility has an owner or an automated task in progress.</p>
        )}
      </section>

      <div className="grid-2" style={{ alignItems: "start", marginBottom: 16 }}>
        <section className="card" aria-labelledby="h-int">
          <div className="card-head"><h2 id="h-int">Integrations (last 24 hours)</h2></div>
          <table className="data">
            <thead><tr><th>Service</th><th>Successful</th><th>Last activity</th></tr></thead>
            <tbody>
              {health.map((h) => (
                <tr key={h.name}>
                  <td>{h.name}{h.note && <div className="small muted">{h.note}</div>}</td>
                  <td className="tnum">{h.total ? `${h.ok}/${h.total} (${pct(h.rate)})` : "No calls"}</td>
                  <td className="small">{h.last ? formatLagos(h.last) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card" aria-labelledby="h-slow">
          <div className="card-head"><h2 id="h-slow">Where work is waiting</h2></div>
          {slow.length ? (
            <table className="data">
              <thead><tr><th>Stage</th><th>Open</th><th>Average wait</th><th>Past target</th></tr></thead>
              <tbody>
                {slow.map((b) => (
                  <tr key={b.stage}>
                    <td>{STAGE_LABELS[b.stage as Stage] ?? b.stage}</td>
                    <td className="tnum">{b.open}</td>
                    <td className="tnum">{b.avg_hours < 48 ? `${b.avg_hours}h` : `${(b.avg_hours / 24).toFixed(1)}d`}</td>
                    <td>{b.over_target ? <span className="badge badge-red">{b.over_target}</span> : <span className="muted">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No open tasks.</p>
          )}
        </section>
      </div>

      <section className="card" aria-labelledby="h-jobs">
        <div className="card-head">
          <h2 id="h-jobs">Automated tasks</h2>
          <div className="row">
            {["", "DEAD", "FAILED", "PENDING", "RUNNING", "SUCCEEDED"].map((s) => (
              <Link key={s || "all"} className={`btn btn-sm ${status === s ? "btn-primary" : ""}`} href={s ? `/admin/automation?status=${s}` : "/admin/automation"}>
                {s ? s.charAt(0) + s.slice(1).toLowerCase() : "All"}
              </Link>
            ))}
          </div>
        </div>
        {jobs.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Updated</th><th>Task</th><th>Facility</th><th>Status</th><th>Attempts</th><th>Last error</th><th /></tr></thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td className="small nowrap">{formatLagos(j.updated_at)}</td>
                    <td className="small">{handlerFor(j.kind)?.label ?? j.kind}</td>
                    <td className="mono small">{j.application_id ? <Link href={`/requests/${j.application_id}`}>{j.ref}</Link> : "—"}</td>
                    <td><span className={`badge ${STATUS_BADGE[j.status] ?? ""}`}>{j.status.charAt(0) + j.status.slice(1).toLowerCase()}</span>{j.status === "FAILED" && <div className="small muted">retry {formatLagos(j.next_run_at)}</div>}</td>
                    <td className="tnum">{j.attempts}/{j.max_attempts}</td>
                    <td className="small" style={{ maxWidth: 280 }}>{j.last_error ?? ""}</td>
                    <td>{["FAILED", "DEAD", "CANCELLED"].includes(j.status) && <JobRecovery jobId={j.id} canCancel={j.status !== "CANCELLED"} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No automated tasks{status ? ` with status ${status.toLowerCase()}` : " yet"}.</p>
        )}
      </section>
    </>
  );
}
