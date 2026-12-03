import Link from "next/link";
import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { formatLagos } from "@/server/time";
import { ROLE_LABELS, type Role } from "@/server/domain/roles";
import { STAGE_LABELS, type Stage } from "@/server/domain/stages";
import { pageHref } from "@/components/SortHeader";
import { OutcomeChip } from "@/components/Status";
import { auditRows } from "@/server/audit-query";
import { AUDIT_CATEGORIES, auditContext, auditLabel, redactDetails } from "@/lib/audit-events";
import { chainStatus } from "@/server/audit-chain";
import { VerifyChain } from "./ChainPanel";

export const metadata = { title: "System audit" };

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page ?? 1) || 1);
  const size = 50;
  const rows = await auditRows(db, sp, size + 1, (page - 1) * size);
  const exportHref = `/admin/audit/export?${new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "page") as [string, string][]).toString()}`;
  const more = rows.length > size;
  const chain = await chainStatus(db);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Audit trail</h1>
          <p>Append-only and hash-chained, so any change or removal is detected. Per-request and per-customer trails: filter by request ID or customer ID. Client IP (server-observed via trusted proxy configuration) and device metadata are recorded separately.</p>
        </div>
      </div>
      <section className="card" aria-labelledby="h-chain" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <h2 id="h-chain">Integrity</h2>
          <VerifyChain />
        </div>
        <p className="small" style={{ margin: 0 }}>
          {chain.last ? (
            chain.last.ok ? (
              <><span className="badge badge-green">Intact</span> Last checked {formatLagos(chain.last.checked_at)}: {Number(chain.last.rows_checked).toLocaleString()} records.</>
            ) : (
              <><span className="badge badge-red">Check failed</span> {formatLagos(chain.last.checked_at)}: chain row {chain.last.broken_seq}. {chain.last.detail}</>
            )
          ) : (
            <>Not checked yet. The daily check runs automatically.</>
          )}{" "}
          {chain.sealed.toLocaleString()} records sealed{chain.unsealed ? `, ${chain.unsealed.toLocaleString()} waiting to be sealed (within a minute)` : ""}.
        </p>
      </section>
      <form className="filters" method="get">
        <div className="field"><label htmlFor="ref">Request ID</label><input id="ref" name="ref" defaultValue={sp.ref ?? ""} /></div>
        <div className="field"><label htmlFor="customer">Customer ID</label><input id="customer" name="customer" defaultValue={sp.customer ?? ""} /></div>
        <div className="field"><label htmlFor="actor">Actor email</label><input id="actor" name="actor" defaultValue={sp.actor ?? ""} /></div>
        <div className="field"><label htmlFor="action">Action</label><input id="action" name="action" defaultValue={sp.action ?? ""} placeholder="e.g. LOGIN, DOCUMENT" /></div>
        <div className="field"><label htmlFor="category">What happened</label><select id="category" name="category" defaultValue={sp.category ?? ""}><option value="">Any</option>{AUDIT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></div>
        <div className="field"><label htmlFor="outcome">Outcome</label><select id="outcome" name="outcome" defaultValue={sp.outcome ?? ""}><option value="">Any</option><option>SUCCESS</option><option>DENIED</option><option>FAILURE</option></select></div>
        <div className="field"><label htmlFor="from">From</label><input id="from" name="from" type="date" defaultValue={sp.from ?? ""} /></div>
        <div className="field"><label htmlFor="to">To</label><input id="to" name="to" type="date" defaultValue={sp.to ?? ""} /></div>
        <button className="btn">Filter</button>
        <a className="btn btn-ghost" href={exportHref}>Export CSV</a>
      </form>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr><th>Time (WAT)</th><th>Actor</th><th>Role</th><th>What happened</th><th>Outcome</th><th>Request / customer</th><th>Stage</th><th>Reason / details</th><th>Client IP</th><th>Device</th><th>Correlation ID</th></tr>
          </thead>
          <tbody>
            {rows.slice(0, size).map((e) => (
              <tr key={e.id}>
                <td className="small nowrap">{formatLagos(e.occurred_at)}</td>
                <td className="small">{e.actor_name ?? e.actor_email ?? "system"}</td>
                <td className="small">{e.actor_role ? ROLE_LABELS[e.actor_role as Role] ?? e.actor_role : "—"}</td>
                <td className="small"><strong>{auditLabel(e.action).label}</strong>{e.document_version ? ` v${e.document_version}` : ""}<div className="muted">{auditContext(e.details, (x) => STAGE_LABELS[x as Stage] ?? x).join(" · ")}</div><div className="muted mono" style={{ fontSize: 11 }}>{e.action}</div></td>
                <td><OutcomeChip outcome={e.outcome} /></td>
                <td className="small">{e.ref ? <Link href={`/admin/audit?ref=${e.ref}`} className="mono">{e.ref}</Link> : "—"}{e.customer_id && <div><Link className="muted" href={`/admin/audit?customer=${e.customer_id}`}>{e.customer_name ?? "customer"}</Link></div>}</td>
                <td className="small">{e.stage ? STAGE_LABELS[e.stage as Stage] ?? e.stage : "—"}</td>
                <td className="small" style={{ maxWidth: 260, wordBreak: "break-word" }}>{e.reason}{Object.keys(e.details ?? {}).length > 0 && <div className="muted mono" style={{ fontSize: 11 }}>{JSON.stringify(redactDetails(e.details)).slice(0, 220)}</div>}</td>
                <td className="small mono">{e.client_ip ?? "—"}</td>
                <td className="small">{e.device ?? "—"}</td>
                <td className="small mono" style={{ fontSize: 11 }}>{e.correlation_id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="pagination">
        {page > 1 && <Link className="btn btn-sm" href={pageHref("/admin/audit", sp, page - 1)}>Newer</Link>}
        {more && <Link className="btn btn-sm" href={pageHref("/admin/audit", sp, page + 1)}>Older</Link>}
      </nav>
    </>
  );
}
