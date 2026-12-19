import Link from "next/link";
import { requireRole } from "../../../_lib/auth";
import { db } from "@/server/db";
import { CX_ACTIONS, CX_ACTIVITY_ROLES, cxReviewerActivity, type ActivityOutcome } from "@/server/cx-activity";
import { ACTION_LABELS, STAGE_LABELS, type Stage, type TaskAction } from "@/server/domain/stages";
import { formatDuration, formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "CX reviewer activity" };

type SP = Record<string, string | undefined>;

const ACTION_TONE: Record<string, string> = {
  RECOMMEND: "badge-green",
  APPROVE: "badge-green",
  RETURN: "badge-warn",
  RETURN_TO_UH: "badge-warn",
  REQUEST_INITIATOR: "badge-warn",
  REJECT: "badge-red",
};

const label = (action: string) => ACTION_LABELS[action as TaskAction] ?? action.replace(/_/g, " ").toLowerCase();
const OUTCOMES: [ActivityOutcome, string][] = [
  ["positive", "Recommended / approved"],
  ["corrections", "Returned for correction"],
  ["declined", "Declined"],
];

export default async function CxReviewerActivityPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireRole([...CX_ACTIVITY_ROLES]);
  const sp = await searchParams;
  const outcome = OUTCOMES.some(([v]) => v === sp.outcome) ? (sp.outcome as ActivityOutcome) : null;
  const filter = { from: sp.from ?? null, to: sp.to ?? null, reviewer: sp.reviewer ?? null, action: sp.action ?? null, outcome };
  const data = await cxReviewerActivity(db, filter);
  const query = (patch: Partial<typeof filter> = {}) => {
    const merged = { ...filter, ...patch };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, String(v));
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  const qs = query().replace(/^\?/, "");
  const s = data.summary;
  const tiles: [string, string | number, string | undefined, string][] = [
    ["Requests reviewed", s.total, `${data.from} to ${data.to} · requests, not actions`, `${query()}#cx-decisions`],
    ["Recommended / approved", s.positive, "Requests with a positive recommendation or approval", `${query({ outcome: "positive", action: null })}#cx-decisions`],
    ["Requests returned for correction (CX)", s.corrections, "Unique requests returned or sent for information by CX reviewers", `${query({ outcome: "corrections", action: null })}#cx-decisions`],
    ["Times returned for correction (CX)", s.return_actions, "Every return action by CX reviewers, including repeat returns on the same request", `${query({ outcome: "corrections", action: null })}#cx-decisions`],
    ["Declined", s.declines, "Requests declined", `${query({ outcome: null, action: "REJECT" })}#cx-decisions`],
    ["Actions recorded", s.actions, "All review decisions in the period", `${query()}#cx-decisions`],
    ["CX reviewers active", s.reviewers, "Reviewers with a decision in the period", "#cx-by-reviewer"],
    ["Awaiting CX review now", s.open_now, "Open CX review tasks", "#cx-open"],
    ["Average time to decide", s.avg_hours ? `${s.avg_hours} h` : "—", "From assignment to decision", "#cx-tat"],
  ];
  return (
    <>
      <PageHeader
        eyebrow="Reports"
        title="CX reviewer activity"
        intro="Every decision CX credit reviewers recorded on retail requests: what they recommended, returned or declined, when, and how long the request waited for them. Read-only."
      />
      <form className="filters" method="get" aria-label="CX reviewer activity filters">
        <div className="field">
          <label htmlFor="from">Decided from</label>
          <input id="from" name="from" type="date" defaultValue={data.from} />
        </div>
        <div className="field">
          <label htmlFor="to">to</label>
          <input id="to" name="to" type="date" defaultValue={data.to} />
        </div>
        <div className="field">
          <label htmlFor="reviewer">Reviewer</label>
          <select id="reviewer" name="reviewer" defaultValue={filter.reviewer ?? ""}>
            <option value="">All CX reviewers</option>
            {data.reviewerOptions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="outcome">Outcome</label>
          <select id="outcome" name="outcome" defaultValue={filter.outcome ?? ""}>
            <option value="">All outcomes</option>
            {OUTCOMES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="action">Action</label>
          <select id="action" name="action" defaultValue={filter.action ?? ""}>
            <option value="">All actions</option>
            {CX_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {label(a)}
              </option>
            ))}
          </select>
        </div>
        <button className="btn">Apply</button>
        <a className="btn btn-ghost" href={`/api/reports/cx-activity?${qs}`}>
          Export CSV
        </a>
      </form>

      <div className="metric-grid" style={{ marginBottom: "var(--space-4)" }}>
        {tiles.map(([k, v, note, href]) => (
          <Link key={k} className="metric" href={href} style={{ color: "inherit", textDecoration: "none" }}>
            <div className="k">{k}</div>
            <div className="v">{v}</div>
            {note && <div className="small muted">{note}</div>}
          </Link>
        ))}
      </div>

      <section className="card" aria-labelledby="cx-all-returns" style={{ marginBottom: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="cx-all-returns">Returns for correction - all officers</h2>
          <span className="small muted">Every return recorded on a request, whichever officer returned it. Same returns count as each request page.</span>
        </div>
        <div className="metric-grid" style={{ marginBottom: "var(--space-4)" }}>
          <Link className="metric" href="#cx-return-accounts" style={{ color: "inherit", textDecoration: "none" }}>
            <div className="k">Times returned for correction (all officers)</div>
            <div className="v">{data.returns.times}</div>
            <div className="small muted">Every return for correction, including repeat returns on the same request</div>
          </Link>
          <Link className="metric" href="#cx-return-accounts" style={{ color: "inherit", textDecoration: "none" }}>
            <div className="k">Accounts returned for correction</div>
            <div className="v">{data.returns.accounts}</div>
            <div className="small muted">Customers with at least one request returned for correction</div>
          </Link>
          <Link className="metric" href="#cx-return-accounts" style={{ color: "inherit", textDecoration: "none" }}>
            <div className="k">Requests returned for correction (all officers)</div>
            <div className="v">{data.returns.requests}</div>
            <div className="small muted">Unique requests returned for correction by any officer</div>
          </Link>
        </div>
        <div className="table-wrap">
          <table className="data small">
            <caption className="sr-only">Times each account was returned for correction</caption>
            <thead>
              <tr id="cx-return-accounts">
                <th scope="col">Account</th>
                <th scope="col" className="num">Requests returned</th>
                <th scope="col" className="num">Times returned</th>
              </tr>
            </thead>
            <tbody>
              {data.returns.byAccount.map((r) => (
                <tr key={r.customer_id}>
                  <td>{r.customer_name}</td>
                  <td className="num">{r.requests}</td>
                  <td className="num">{r.times}</td>
                </tr>
              ))}
              {!data.returns.byAccount.length && (
                <tr>
                  <td colSpan={3} className="muted">
                    No requests were returned for correction in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="cx-by-reviewer">
        <div className="card-head">
          <h2 id="cx-by-reviewer">Activity by reviewer</h2>
          <span className="small muted">Requests counted once; returns (times) counts every return action</span>
        </div>
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr>
                <th scope="col">Reviewer</th>
                <th scope="col" className="num">Requests reviewed</th>
                <th scope="col" className="num">Actions</th>
                <th scope="col" className="num">Recommended / approved</th>
                <th scope="col" className="num">Returned (requests)</th>
                <th scope="col" className="num">Returned (times)</th>
                <th scope="col" className="num">Declined</th>
                <th scope="col">Average time to decide</th>
              </tr>
            </thead>
            <tbody>
              {data.reviewers.map((r) => (
                <tr key={r.reviewer_id}>
                  <td>
                    <Link href={query({ reviewer: r.reviewer_id, action: null, outcome: null })}>{r.reviewer_name}</Link>
                    <div className="small muted">{r.reviewer_email}</div>
                  </td>
                  <td className="num"><Link href={query({ reviewer: r.reviewer_id, action: null, outcome: null })}>{r.total}</Link></td>
                  <td className="num">{r.actions}</td>
                  <td className="num">{r.positive}</td>
                  <td className="num">{r.corrections}</td>
                  <td className="num">{r.return_actions}</td>
                  <td className="num">{r.declines}</td>
                  <td>{r.avg_hours ? `${r.avg_hours} h` : "—"}</td>
                </tr>
              ))}
              {!data.reviewers.length && (
                <tr>
                  <td colSpan={8} className="muted">
                    No CX reviewer decisions in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="cx-tat" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="cx-tat">Turnaround time by review stage</h2>
          <span className="small muted">Completed stage steps in this period</span>
        </div>
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr>
                <th scope="col">Review stage</th>
                <th scope="col" className="num">Reviews completed</th>
                <th scope="col" className="num">Average TAT</th>
                <th scope="col" className="num">Longest TAT</th>
              </tr>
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
              {!data.stageTat.length && (
                <tr>
                  <td colSpan={4} className="muted">
                    No completed review stages in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="cx-open" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="cx-open">Awaiting CX review now</h2>
          <span className="small muted">{data.openTasks.length} open task{data.openTasks.length === 1 ? "" : "s"}</span>
        </div>
        {data.openTasks.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No requests are waiting for a CX credit reviewer.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data small">
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Product</th>
                  <th scope="col">Stage</th>
                  <th scope="col">Assigned reviewer</th>
                  <th scope="col">Waiting since</th>
                </tr>
              </thead>
              <tbody>
                {data.openTasks.map((t) => (
                  <tr key={t.task_id}>
                    <td><Link className="mono" href={`/requests/${t.application_id}`}>{t.ref}</Link></td>
                    <td>{t.customer_name ?? "—"}</td>
                    <td>{t.product_label ?? t.product_code ?? "—"}</td>
                    <td className="small">{STAGE_LABELS[t.stage as Stage] ?? t.stage}</td>
                    <td>{t.assignee_name ?? <span className="badge badge-red">Unassigned</span>}</td>
                    <td className="small">{formatLagos(t.entered_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="cx-decisions" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="cx-decisions">Review decisions</h2>
        </div>
        <p className="small muted" style={{ marginTop: 0 }}>
          <strong>Current</strong> means the decision is in force. <strong>Superseded</strong> means it was replaced by a later decision after a correction, rework or change.
        </p>
        <div className="table-wrap">
          <table className="data small">
            <thead>
              <tr>
                <th scope="col">Request</th>
                <th scope="col">Customer</th>
                <th scope="col">Product</th>
                <th scope="col">Reviewer</th>
                <th scope="col">Action</th>
                <th scope="col">Reason</th>
                <th scope="col">Decided</th>
                <th scope="col">Time to decide</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.decision_id}>
                  <td>
                    <Link href={`/requests/${r.application_id}`}>{r.ref}</Link>
                  </td>
                  <td>{r.customer_name ?? "—"}</td>
                  <td>{r.product_label ?? r.product_code ?? "—"}</td>
                  <td>{r.reviewer_name}</td>
                  <td>
                    <span className={`badge ${ACTION_TONE[r.action] ?? ""}`}>{label(r.action)}</span>
                  </td>
                  <td className="small">{r.reason ?? "—"}</td>
                  <td>{formatLagos(r.decided_at)}</td>
                  <td>{formatDuration(Number(r.turnaround_ms))}</td>
                  <td>
                    {r.invalidated_at ? (
                      <span className="badge badge-warn" title="Superseded: replaced by a later decision after a correction, rework or change.">Superseded</span>
                    ) : (
                      <span className="badge badge-green" title="Current: this decision is in force.">Current</span>
                    )}
                  </td>
                </tr>
              ))}
              {!data.rows.length && (
                <tr>
                  <td colSpan={9} className="muted">
                    No CX reviewer decisions in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
