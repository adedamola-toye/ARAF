import Link from "next/link";
import { Banknote, CheckCircle2, ClipboardList, Clock, UsersRound, XCircle } from "lucide-react";
import { requireRole } from "../../_lib/auth";
import { db } from "@/server/db";
import { merchantHeadDashboard } from "@/server/merchant-head-dashboard";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { StageChip } from "@/components/Status";
import { StatTile, TileRow } from "@/components/ui/Tiles";

export const metadata = { title: "Merchant Head dashboard" };
export const dynamic = "force-dynamic";

const ic = { className: "icon", "aria-hidden": true } as const;

export default async function MerchantHeadDashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { session } = await requireRole(["MERCHANT_OFFICER_HEAD"]);
  const sp = await searchParams;
  const data = await merchantHeadDashboard(db, session.staffId, { from: sp.from ?? null, to: sp.to ?? null });
  const s = data.summary;

  return (
    <>
      <PageHeader
        eyebrow="Dashboard"
        title="Merchant Head dashboard"
        intro={
          <>
            Requests submitted by your Merchant Officers and Merchant Leads, the requests your Leads have approved or rejected, and your team&apos;s activity. Scope: <strong>{data.head.name}</strong> and the Merchant Officer line.
          </>
        }
      />

      <form className="filters" method="get" aria-label="Merchant Head dashboard filters">
        <div className="field">
          <label htmlFor="from">Submitted / decided from</label>
          <input id="from" name="from" type="date" defaultValue={data.from ?? ""} />
        </div>
        <div className="field">
          <label htmlFor="to">to</label>
          <input id="to" name="to" type="date" defaultValue={data.to ?? ""} />
        </div>
        <button className="btn">Apply</button>
        <Link className="btn btn-ghost" href="/merchant-head">
          Reset
        </Link>
      </form>

      {data.team.length === 0 && (
        <div className="alert alert-info" role="status">
          No Merchant Officers or Merchant Leads are mapped to you yet. A Super Admin sets the Merchant Officer reporting lines under Administration → Reporting lines.
        </div>
      )}

      <TileRow label="Merchant Head overview">
        <StatTile tone="blue" icon={<ClipboardList {...ic} />} label="Requests submitted" value={s.submitted} hint={`${s.merchantOfficerSubmitted} by Merchant Officers · ${s.leadSubmitted} by Leads`} />
        <StatTile tone="yellow" icon={<Banknote {...ic} />} label="Requested value" value={formatKobo(s.requestedKobo)} hint="Submitted by your team" privateValue />
        <StatTile tone="green" icon={<CheckCircle2 {...ic} />} label="Approved by Merchant Leads" value={s.leadApproved} hint={formatKobo(s.leadApprovedKobo)} privateValue />
        <StatTile tone="red" icon={<XCircle {...ic} />} label="Rejected by Merchant Leads" value={s.leadRejected} hint={formatKobo(s.leadRejectedKobo)} privateValue />
        <StatTile tone="violet" icon={<UsersRound {...ic} />} label="Team members" value={s.teamMembers} hint={`${s.leads} Lead${s.leads === 1 ? "" : "s"} · ${s.officers} Officer${s.officers === 1 ? "" : "s"}`} />
      </TileRow>

      <TileRow label="Request status">
        <StatTile tone="yellow" icon={<Clock {...ic} />} label="In progress" value={s.inProgress} hint="Awaiting a decision or disbursement" />
        <StatTile tone="green" icon={<CheckCircle2 {...ic} />} label="Fully approved" value={s.approved} hint="Past final approval" />
        <StatTile tone="red" icon={<XCircle {...ic} />} label="Rejected" value={s.rejected} hint={formatKobo(s.rejectedKobo)} privateValue />
        <StatTile tone="violet" icon={<Banknote {...ic} />} label="Disbursed" value={s.disbursed} hint={formatKobo(s.disbursedKobo)} privateValue />
      </TileRow>

      <section className="card" aria-labelledby="h-requests" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="h-requests">Requests submitted by your team</h2>
          <span className="small muted">{s.merchantOfficerSubmitted} from Merchant Officers · {s.leadSubmitted} from Merchant Leads</span>
        </div>
        {data.requests.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No requests submitted by your team in this period.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data small">
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Product</th>
                  <th scope="col">Submitted by</th>
                  <th scope="col" className="num">Requested</th>
                  <th scope="col">Submitted</th>
                  <th scope="col">Current stage</th>
                </tr>
              </thead>
              <tbody>
                {data.requests.slice(0, 250).map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link className="mono" href={`/requests/${r.id}`}>
                        {r.ref}
                      </Link>
                    </td>
                    <td>{r.customerName ?? "—"}</td>
                    <td>{r.product}</td>
                    <td>
                      {r.officerName}
                      <div className="small muted">{r.officerRoleLabel}</div>
                    </td>
                    <td className="num">{formatKobo(r.requestedKobo)}</td>
                    <td className="small">{formatLagos(r.submittedAt)}</td>
                    <td>
                      <StageChip stage={r.stage as Parameters<typeof StageChip>[0]["stage"]} status={r.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.requests.length > 250 && <p className="small muted">Showing the latest 250 of {data.requests.length} requests. Narrow the dates to see more.</p>}
      </section>

      <section className="card" aria-labelledby="h-lead-decisions" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="h-lead-decisions">Requests approved and rejected by Merchant Leads</h2>
          <span className="small muted">{s.leadApproved} approved · {s.leadRejected} rejected</span>
        </div>
        {data.leadDecisions.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No Merchant Lead approvals or rejections in this period.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data small">
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Product</th>
                  <th scope="col" className="num">Amount</th>
                  <th scope="col">Merchant Lead</th>
                  <th scope="col">Decision</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Decided</th>
                  <th scope="col">Current stage</th>
                </tr>
              </thead>
              <tbody>
                {data.leadDecisions.slice(0, 250).map((d) => (
                  <tr key={d.id}>
                    <td>
                      <Link className="mono" href={`/requests/${d.applicationId}`}>
                        {d.ref}
                      </Link>
                    </td>
                    <td>{d.customerName ?? "—"}</td>
                    <td>{d.product}</td>
                    <td className="num">{formatKobo(d.requestedKobo)}</td>
                    <td>
                      {d.leadName}
                      <div className="small muted">{d.leadEmail}</div>
                    </td>
                    <td>
                      <span className={`badge ${d.outcome === "APPROVED" ? "badge-green" : "badge-red"}`}>
                        {d.outcome === "APPROVED" ? "Approved" : "Rejected"}
                      </span>
                    </td>
                    <td className="small">{d.reason ?? "—"}</td>
                    <td className="small">{formatLagos(d.decidedAt)}</td>
                    <td className="small">{d.currentStageLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.leadDecisions.length > 250 && <p className="small muted">Showing the latest 250 of {data.leadDecisions.length} Lead decisions. Narrow the dates to see more.</p>}
      </section>

      <section className="card" aria-labelledby="h-team-activity" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="h-team-activity">Team member activity</h2>
          <span className="small muted">{data.team.length} team members</span>
        </div>
        {data.memberActivity.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No team members are mapped to you yet.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data small">
              <thead>
                <tr>
                  <th scope="col">Team member</th>
                  <th scope="col">Role</th>
                  <th scope="col" className="num">Requests submitted</th>
                  <th scope="col" className="num">Requested</th>
                  <th scope="col" className="num">Actions</th>
                  <th scope="col" className="num">Approvals</th>
                  <th scope="col" className="num">Rejections</th>
                  <th scope="col" className="num">Returns</th>
                  <th scope="col">Last activity</th>
                </tr>
              </thead>
              <tbody>
                {data.memberActivity.map((m) => (
                  <tr key={m.id}>
                    <td>
                      {m.name}
                      <div className="small muted">{m.email}</div>
                    </td>
                    <td>{m.roleLabel}</td>
                    <td className="num">{m.submitted}</td>
                    <td className="num">{formatKobo(m.submittedKobo)}</td>
                    <td className="num">{m.actions}</td>
                    <td className="num">{m.approvals}</td>
                    <td className="num">{m.rejections}</td>
                    <td className="num">{m.returns}</td>
                    <td className="small">{m.lastActivityAt ? formatLagos(m.lastActivityAt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="h-recent-activity" style={{ marginTop: "var(--space-4)" }}>
        <div className="card-head">
          <h2 id="h-recent-activity">Recent team activity</h2>
          <span className="small muted">Latest submissions and decisions</span>
        </div>
        {data.recentActivity.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            No team activity in this period.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data small">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Team member</th>
                  <th scope="col">Activity</th>
                  <th scope="col">Request</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Product</th>
                  <th scope="col" className="num">Amount</th>
                  <th scope="col">Stage</th>
                  <th scope="col">Reason</th>
                </tr>
              </thead>
              <tbody>
                {data.recentActivity.slice(0, 50).map((a) => (
                  <tr key={a.id}>
                    <td className="small">{formatLagos(a.at)}</td>
                    <td>
                      {a.memberName}
                      <div className="small muted">{a.memberRoleLabel}</div>
                    </td>
                    <td>
                      <span className={`badge ${a.outcome === "APPROVED" ? "badge-green" : a.outcome === "REJECTED" ? "badge-red" : a.outcome === "RETURNED" ? "badge-warn" : "badge-blue"}`}>{a.actionLabel}</span>
                    </td>
                    <td>
                      <Link className="mono" href={`/requests/${a.applicationId}`}>
                        {a.ref}
                      </Link>
                    </td>
                    <td>{a.customerName ?? "—"}</td>
                    <td>{a.product}</td>
                    <td className="num">{formatKobo(a.requestedKobo)}</td>
                    <td className="small">{a.stageLabel}</td>
                    <td className="small">{a.reason ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
