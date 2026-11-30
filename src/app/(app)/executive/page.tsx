import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "../../_lib/auth";
import { db } from "@/server/db";
import { executiveAccess, executiveOpenTasks, executiveOverview } from "@/server/executive";
import { STAGES, STAGE_LABELS, type Stage } from "@/server/domain/stages";
import { formatKobo } from "@/server/money";
import { formatLagos, formatDuration } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "God's Eye" };
const n = (v: unknown) => Number(v ?? 0).toLocaleString("en-NG");
const ALT_STATUS: Record<string, string> = { UNDER_BPM_REVIEW: "Altphones: BPM review", UNDER_PM_REVIEW: "Altphones: Product Manager review", UNDER_UNIT_HEAD_REVIEW: "Altphones: Unit Head review", APPROVED: "Altphones: approved, awaiting disbursement" };

function Csv({ dataset }: { dataset: string }) {
  return (
    <a className="btn btn-ghost btn-sm" href={`/api/executive/export?dataset=${dataset}`}>
      Export CSV
    </a>
  );
}

export default async function Executive({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { session } = await requireUser();
  if (!(await executiveAccess(db, session.staffId))) redirect("/forbidden");
  const sp = await searchParams;
  const stage = (STAGES as readonly string[]).includes(sp.stage ?? "") ? sp.stage! : null;
  const now = new Date();
  const o = await executiveOverview(db, now);
  // A stage link filters the bottleneck and approval-queue rows to that stage, like the Wakeel oversight view,
  // and lists the open tasks in that stage so the link leads somewhere useful.
  const bottlenecks = stage ? o.bottlenecks.filter((b) => b.stage === stage) : o.bottlenecks;
  const queues = stage ? o.queues.filter((q) => q.stage === stage) : o.queues;
  const openTasks = stage ? await executiveOpenTasks(db, now, { stage }) : [];
  const stageHref = (s: string) => `/executive?stage=${encodeURIComponent(s)}`;
  const metric = (k: string, v: string, sub?: string) => (
    <div key={k} className="metric">
      <div className="k">{k}</div>
      <div className="v tnum">{v}</div>
      {sub && <div className="small muted">{sub}</div>}
    </div>
  );
  return (
    <>
      <PageHeader eyebrow="Reporting" title="God's Eye" intro={<>Institution-wide, read-only view across retail, WakeelBoost and Altphones. Figures are from ARAF&apos;s own records (core banking is not connected) as of {formatLagos(o.asOf)}. This view cannot approve or change anything.</>} />
      <section aria-labelledby="h-flow">
        <h2 id="h-flow" className="section-title">Requests to repayments</h2>
        <div className="metric-grid">
          {metric("Requests submitted", n(o.requests.all), `${n(o.requests.last30)} in the last 30 days · ${formatKobo(o.requests.last30Kobo)}`)}
          {metric("Final approvals", n(o.approvals.all), `${n(o.approvals.last30)} in the last 30 days`)}
          {metric("Bookings", n(o.bookings.all), `${formatKobo(o.bookings.principalKobo)} principal`)}
          {metric("Disbursements", n(o.disbursements.all), `${formatKobo(o.disbursements.kobo)} · ${formatKobo(o.disbursements.last30Kobo)} in 30 days`)}
          {metric("Repayments recorded", formatKobo(o.repayments.retailKobo), `Altphones historical: ${formatKobo(o.repayments.historicalKobo)}`)}
          {metric("Outstanding facilities", n(o.outstanding.facilities), `${formatKobo(o.outstanding.kobo)} · historical Altphones ${formatKobo(o.outstanding.historicalKobo)}`)}
        </div>
      </section>

      <section className="card" aria-labelledby="h-bn" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head"><h2 id="h-bn">Bottlenecks by stage</h2><Csv dataset="bottlenecks" /></div>
        <p className="small muted" style={{ marginTop: 0 }}>Open ARAF tasks ranked by average time in the stage, compared with the service targets set in Administration.</p>
        {stage && (
          <p className="small" style={{ marginTop: 0 }}>
            Showing only <strong>{STAGE_LABELS[stage as Stage] ?? stage}</strong>.
          </p>
        )}
        {bottlenecks.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Stage</th><th scope="col" className="num">Open</th><th scope="col" className="num">Average wait</th><th scope="col" className="num">Longest wait</th><th scope="col" className="num">Target</th><th scope="col" className="num">Over target</th></tr></thead>
              <tbody>
                {bottlenecks.map((b) => (
                  <tr key={b.stage}>
                    <td><Link href={stageHref(b.stage)} aria-current={stage === b.stage ? "page" : undefined}>{STAGE_LABELS[b.stage as Stage] ?? b.stage}</Link></td>
                    <td className="num">{n(b.n)}</td>
                    <td>{formatDuration(b.avg_secs * 1000)}</td>
                    <td>{formatDuration(b.max_secs * 1000)}</td>
                    <td className="num">{b.target_hours === null ? "—" : `${b.target_hours} h`}</td>
                    <td className="num">{b.target_hours === null ? "—" : n(b.overdue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="small muted">{stage ? "No open tasks at this stage." : "No open tasks."}</p>}
      </section>

      {stage && (
        <section className="card" aria-labelledby="h-tasks" style={{ marginTop: "var(--space-4)" }}>
          <div className="card-head">
            <h2 id="h-tasks">Open tasks at {STAGE_LABELS[stage as Stage] ?? stage}</h2>
            <Link className="btn btn-ghost btn-sm" href="/executive">Clear stage filter</Link>
          </div>
          <p className="small muted" style={{ marginTop: 0 }}>Institution-wide open tasks in this stage, oldest first.</p>
          {openTasks.length ? (
            <div className="table-wrap">
              <table className="data responsive">
                <thead><tr><th scope="col">Request</th><th scope="col" className="num">Requested</th><th scope="col">Required next action</th><th scope="col">Held by</th><th scope="col">Waiting</th></tr></thead>
                <tbody>
                  {openTasks.map((t) => {
                    const late = t.target_hours !== null && t.waiting_secs > t.target_hours * 3600;
                    return (
                      <tr key={t.task_id}>
                        <td data-label="Request"><span className="mono">{t.ref}</span></td>
                        <td className="num" data-label="Requested">{t.requested_amount_kobo ? formatKobo(Number(t.requested_amount_kobo)) : "—"}</td>
                        <td data-label="Required next action">{t.required_action}</td>
                        <td data-label="Held by">{t.holder ?? <span className="badge badge-red">Unassigned</span>}</td>
                        <td data-label="Waiting">
                          {formatDuration(t.waiting_secs * 1000)}
                          {late && <div><span className="badge badge-red">Over {t.target_hours} h target</span></div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="small muted">No open tasks at this stage.</p>}
        </section>
      )}

      <div className="grid-2" style={{ marginTop: "var(--space-4)" }}>
        <section className="card" aria-labelledby="h-q">
          <div className="card-head"><h2 id="h-q">Approval queues</h2><Csv dataset="queues" /></div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">Stage</th><th scope="col" className="num">Open</th><th scope="col" className="num">Unassigned</th><th scope="col">Oldest since</th></tr></thead>
              <tbody>
                {queues.map((q) => <tr key={q.stage}><td><Link href={stageHref(q.stage)} aria-current={stage === q.stage ? "page" : undefined}>{STAGE_LABELS[q.stage as Stage] ?? q.stage}</Link></td><td className="num">{n(q.n)}</td><td className="num">{n(q.unassigned)}</td><td className="small">{formatLagos(q.oldest)}</td></tr>)}
                {o.altQueues.map((q) => <tr key={q.status}><td>{ALT_STATUS[q.status] ?? q.status}</td><td className="num">{n(q.n)}</td><td className="num">—</td><td>—</td></tr>)}
                {!queues.length && !o.altQueues.length && <tr><td colSpan={4} className="muted">{stage ? "Nothing waiting at this stage." : "Nothing waiting."}</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <section className="card" aria-labelledby="h-stock">
          <h2 id="h-stock">Stock utilisation (Altphones)</h2>
          <div className="metric-grid">
            {metric("Phones in stock", n(o.stock.physical))}
            {metric("Reserved for paid customers", n(o.stock.reserved))}
            {metric("Issued in 30 days", n(o.stock.issued30))}
            {metric("Stock-holding locations with none", `${n(o.stock.empty)} of ${n(o.stock.locations)}`)}
          </div>
        </section>
      </div>

      <section className="card" aria-labelledby="h-staff" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head"><h2 id="h-staff">Staff productivity (last 30 days)</h2><Csv dataset="productivity" /></div>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th scope="col">Staff</th><th scope="col" className="num">Requests submitted</th><th scope="col" className="num">Decisions</th><th scope="col" className="num">Altphones sales</th></tr></thead>
            <tbody>{o.productivity.length ? o.productivity.map((p) => <tr key={p.name}><td>{p.name}</td><td className="num">{n(p.submitted)}</td><td className="num">{n(p.decisions)}</td><td className="num">{n(p.alt_sales)}</td></tr>) : <tr><td colSpan={4} className="muted">No activity in the last 30 days.</td></tr>}</tbody>
          </table>
        </div>
      </section>

      <div className="grid-2" style={{ marginTop: "var(--space-4)" }}>
        <section className="card" aria-labelledby="h-bpm">
          <div className="card-head"><h2 id="h-bpm">BPM performance</h2><Csv dataset="bpm" /></div>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th scope="col">BPM</th><th scope="col" className="num">Decided</th><th scope="col" className="num">Approved</th><th scope="col" className="num">Waiting</th><th scope="col" className="num">Avg hours</th></tr></thead>
              <tbody>{o.bpm.length ? o.bpm.map((b) => <tr key={b.name}><td>{b.name}</td><td className="num">{n(b.decided)}</td><td className="num">{n(b.approved)}</td><td className="num">{n(b.waiting)}</td><td className="num">{b.avg_hours ?? "—"}</td></tr>) : <tr><td colSpan={5} className="muted">No BPM set up.</td></tr>}</tbody>
            </table>
          </div>
        </section>
        <section className="card" aria-labelledby="h-mig">
          <div className="card-head"><h2 id="h-mig">Historical migration</h2><Csv dataset="historical" /></div>
          <p className="small" style={{ marginTop: 0 }}>Batches: {o.migration.length ? o.migration.map((m) => `${m.status.toLowerCase()} ${m.n}`).join(" · ") : "none yet"}</p>
          <ul className="plain-list small">{o.historical.map((h) => <li key={h.repayment_status ?? "none"}>{(h.repayment_status ?? "—").replace(/_/g, " ").toLowerCase()}: {n(h.n)} accounts</li>)}</ul>
        </section>
      </div>

      <section className="card" aria-labelledby="h-loc" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head"><h2 id="h-loc">Location performance</h2><Csv dataset="locations" /></div>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th scope="col">Location</th><th scope="col">State</th><th scope="col" className="num">Altphones sales</th><th scope="col" className="num">Completed</th><th scope="col" className="num">Retail requests</th><th scope="col" className="num">In stock</th><th scope="col" className="num">Reserved</th></tr></thead>
            <tbody>{o.locations.map((l) => <tr key={`${l.name}-${l.state}`}><td>{l.name}</td><td>{l.state}</td><td className="num">{n(l.alt_sales)}</td><td className="num">{n(l.alt_completed)}</td><td className="num">{n(l.retail)}</td><td className="num">{n(l.physical)}</td><td className="num">{n(l.reserved)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="h-kyc" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head"><h2 id="h-kyc">Vendor Financing KYC exceptions</h2><Csv dataset="kyc" /></div>
        <p className="small muted" style={{ marginTop: 0 }}>Business photographs a Team Lead did not upload, with the reason given. Not rejections.</p>
        {o.kyc.length ? (
          <ul className="plain-list small">{o.kyc.map((k) => <li key={`${k.ref}-${k.decided_at}`}><span className="mono">{k.ref}</span> · {k.team_lead} · {formatLagos(k.decided_at)} · “{k.reason}”</li>)}</ul>
        ) : (
          <p className="small muted">None.</p>
        )}
      </section>
    </>
  );
}
