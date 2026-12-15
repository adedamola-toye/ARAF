import Link from "next/link";
import { requireRole } from "../../../_lib/auth";
import { db } from "@/server/db";
import { DO_ACTIONS, DO_ACTIVITY_ROLES, disbursementOfficerActivity, type DoActivityOutcome } from "@/server/do-activity";
import { ACTION_LABELS, STAGE_LABELS, type Stage, type TaskAction } from "@/server/domain/stages";
import { ROLE_LABELS, type Role } from "@/server/domain/roles";
import { formatDuration, formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Disbursement Officer activity" };

type SP = Record<string, string | undefined>;
const OUTCOMES: [DoActivityOutcome, string][] = [
  ["positive", "Approved / initiated / verified"],
  ["corrections", "Returned for correction"],
  ["declined", "Declined"],
];
const TONE: Record<string, string> = {
  APPROVE: "badge-green",
  APPROVE_DISBURSEMENT: "badge-green",
  APPROVE_BOOKING: "badge-green",
  OKAY: "badge-green",
  CLEAR_PACK: "badge-green",
  VERIFY_DOCUMENTS: "badge-green",
  INITIATE_BOOKING: "badge-green",
  RETURN: "badge-warn",
  SEND_FOR_CORRECTION: "badge-warn",
  REJECT: "badge-red",
};
const label = (action: string) => ACTION_LABELS[action as TaskAction] ?? action.replace(/_/g, " ").toLowerCase();

export default async function DisbursementOfficerActivityPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireRole([...DO_ACTIVITY_ROLES]);
  const sp = await searchParams;
  const outcome = OUTCOMES.some(([v]) => v === sp.outcome) ? (sp.outcome as DoActivityOutcome) : null;
  const filter = { from: sp.from ?? null, to: sp.to ?? null, officer: sp.officer ?? null, action: sp.action ?? null, outcome };
  const data = await disbursementOfficerActivity(db, filter);
  const query = (patch: Partial<typeof filter> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filter, ...patch })) if (v) p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  const s = data.summary;
  const tiles: [string, string | number, string, string][] = [
    ["Requests handled", s.total, `${data.from} to ${data.to} · unique requests`, `${query()}#do-decisions`],
    ["Actions recorded", s.actions, "All disbursement desk decisions", `${query()}#do-decisions`],
    ["Approved / initiated / verified", s.positive, "Requests progressed", `${query({ outcome: "positive", action: null })}#do-decisions`],
    ["Returned for correction", s.corrections, "Requests returned", `${query({ outcome: "corrections", action: null })}#do-decisions`],
    ["Declined", s.declines, "Requests declined", `${query({ outcome: "declined", action: null })}#do-decisions`],
    ["Officers active", s.officers, "Disbursement officers with activity", "#do-by-officer"],
    ["Awaiting disbursement desks", s.open_now, "Open DO1 / DO2 / PDO tasks", "#do-open"],
    ["Average time to act", s.avg_hours ? `${s.avg_hours} h` : "—", "From assignment to decision", "#do-tat"],
  ];
  return (
    <>
      <PageHeader
        eyebrow="Reports"
        title="Disbursement Officer activity"
        intro="What Disbursement Officer 1, Disbursement Officer 2 and the Pre-disbursement Officer desk did on retail requests: initiated, approved, verified, returned or declined, with time to act. Read-only."
      />
      <form className="filters" method="get" aria-label="Disbursement Officer activity filters">
        <div className="field"><label htmlFor="from">Decided from</label><input id="from" name="from" type="date" defaultValue={data.from} /></div>
        <div className="field"><label htmlFor="to">to</label><input id="to" name="to" type="date" defaultValue={data.to} /></div>
        <div className="field">
          <label htmlFor="officer">Officer</label>
          <select id="officer" name="officer" defaultValue={filter.officer ?? ""}>
            <option value="">All disbursement officers</option>
            {data.officerOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="outcome">Outcome</label>
          <select id="outcome" name="outcome" defaultValue={filter.outcome ?? ""}>
            <option value="">All outcomes</option>
            {OUTCOMES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="action">Action</label>
          <select id="action" name="action" defaultValue={filter.action ?? ""}>
            <option value="">All actions</option>
            {DO_ACTIONS.map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </select>
        </div>
        <button className="btn">Apply</button>
        <Link className="btn btn-ghost" href="/reports/cx-reviewer-activity">CX reviewer activity</Link>
      </form>

      <div className="metric-grid" style={{ marginBottom: "var(--space-4)" }}>
        {tiles.map(([k, v, note, href]) => (
          <Link key={k} className="metric" href={href} style={{ color: "inherit", textDecoration: "none" }}>
            <div className="k">{k}</div>
            <div className="v">{v}</div>
            <div className="small muted">{note}</div>
          </Link>
        ))}
      </div>

      <section className="card" aria-labelledby="do-by-officer">
        <div className="card-head">
          <h2 id="do-by-officer">Activity by officer</h2>
          <span className="small muted">Requests count unique requests, not actions</span>
        </div>
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr>
                <th scope="col">Officer</th>
                <th scope="col">Role</th>
                <th scope="col" className="num">Requests handled</th>
                <th scope="col" className="num">Actions</th>
                <th scope="col" className="num">Approved / initiated</th>
                <th scope="col" className="num">Returned</th>
                <th scope="col" className="num">Declined</th>
                <th scope="col">Average time to act</th>
              </tr>
            </thead>
            <tbody>
              {data.officers.map((o) => (
                <tr key={o.officer_id}>
                  <td>
                    <Link href={query({ officer: o.officer_id, action: null, outcome: null })}>{o.officer_name}</Link>
                    <div className="small muted">{o.officer_email}</div>
                  </td>
                  <td className="small">{o.roles.split(", ").map((r) => ROLE_LABELS[r as Role] ?? r).join(", ")}</td>
                  <td className="num"><Link href={query({ officer: o.officer_id, action: null, outcome: null })}>{o.total}</Link></td>
                  <td className="num">{o.actions}</td>
                  <td className="num">{o.positive}</td>
                  <td className="num">{o.corrections}</td>
                  <td className="num">{o.declines}</td>
                  <td>{o.avg_hours ? `${o.avg_hours} h` : "—"}</td>
                </tr>
              ))}
              {!data.officers.length && (
                <tr><td colSpan={8} className="muted">No disbursement officer activity in this period.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="do-tat" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="do-tat">Turnaround time by disbursement stage</h2>
          <span className="small muted">Completed stage steps in this period</span>
        </div>
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr><th scope="col">Stage</th><th scope="col" className="num">Steps completed</th><th scope="col" className="num">Average TAT</th><th scope="col" className="num">Longest TAT</th></tr>
            </thead>
            <tbody>
              {data.stageTat.map((r) => (
                <tr key={r.stage}>
                  <td>{STAGE_LABELS[r.stage as Stage] ?? r.stage}</td>
                  <td className="num">{r.reviews}</td>
                  <td className="num">{r.avg_hours ? `${r.avg_hours} h` : "—"}</td>
                  <td className="num">{r.max_hours ? `${r.max_hours} h` : "—"}</td>
                </tr>
              ))}
              {!data.stageTat.length && <tr><td colSpan={4} className="muted">No completed disbursement stages in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="do-open" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="do-open">Waiting for a disbursement desk now</h2>
          <span className="small muted">{data.openTasks.length} open task{data.openTasks.length === 1 ? "" : "s"}</span>
        </div>
        {!data.openTasks.length ? (
          <p className="muted" style={{ margin: 0 }}>No retail requests are waiting for a disbursement desk.</p>
        ) : (
          <div className="table-wrap">
            <table className="data small">
              <thead>
                <tr><th scope="col">Request</th><th scope="col">Customer</th><th scope="col">Product</th><th scope="col">Stage</th><th scope="col">Desk / officer</th><th scope="col">Waiting since</th></tr>
              </thead>
              <tbody>
                {data.openTasks.map((t) => (
                  <tr key={t.task_id}>
                    <td><Link className="mono" href={`/requests/${t.application_id}`}>{t.ref}</Link></td>
                    <td>{t.customer_name ?? "—"}</td>
                    <td>{t.product_label ?? t.product_code ?? "—"}</td>
                    <td className="small">{STAGE_LABELS[t.stage as Stage] ?? t.stage}</td>
                    <td>{t.assignee_name ?? <span className="badge badge-red">Unassigned</span>}<div className="small muted">{ROLE_LABELS[t.assignee_role as Role] ?? t.assignee_role}</div></td>
                    <td className="small">{formatLagos(t.entered_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="do-decisions" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="do-decisions">Disbursement decisions</h2>
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>
          <strong>Current</strong> means the decision is in force. <strong>Superseded</strong> means it was replaced by a later decision after a correction, rework or change.
        </p>
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr>
                <th scope="col">Request</th><th scope="col">Customer</th><th scope="col">Product</th><th scope="col">Officer</th><th scope="col">Action</th><th scope="col">Reason</th><th scope="col">Decided</th><th scope="col">Time to act</th><th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.decision_id}>
                  <td><Link href={`/requests/${r.application_id}`}>{r.ref}</Link></td>
                  <td>{r.customer_name ?? "—"}</td>
                  <td>{r.product_label ?? r.product_code ?? "—"}</td>
                  <td>{r.officer_name}<div className="small muted">{ROLE_LABELS[r.actor_role as Role] ?? r.actor_role}</div></td>
                  <td><span className={`badge ${TONE[r.action] ?? ""}`}>{label(r.action)}</span></td>
                  <td className="small">{r.reason ?? "—"}</td>
                  <td>{formatLagos(r.decided_at)}</td>
                  <td>{formatDuration(Number(r.turnaround_ms))}</td>
                  <td>{r.invalidated_at ? <span className="badge badge-warn" title="Superseded: replaced by a later decision after a correction, rework or change.">Superseded</span> : <span className="badge badge-green" title="Current: this decision is in force.">Current</span>}</td>
                </tr>
              ))}
              {!data.rows.length && <tr><td colSpan={9} className="muted">No disbursement officer activity in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
