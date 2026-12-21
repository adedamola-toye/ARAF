import { slaPolicy, slaStatus } from "@/server/domain/sla-reminders";
import Link from "next/link";
import { requireUser } from "../../_lib/auth";
import { db } from "@/server/db";
import { actionQueue, type QueueSort } from "@/server/domain/views";
import { STAGE_LABELS, type Stage } from "@/server/domain/stages";
import { ROLE_LABELS, type Role } from "@/server/domain/roles";
import { formatKobo } from "@/server/money";
import { formatDuration, formatLagos } from "@/server/time";
import { pageHref } from "@/components/SortHeader";
import { PageHeader } from "@/components/PageHeader";
import { StageChip } from "@/components/Status";
import { AlarmClock, ArrowRight, Banknote, Inbox, RotateCcw, Search, Wallet } from "lucide-react";
import { Avatar, StatTile, TileRow } from "@/components/ui/Tiles";
import { customerReturned } from "@/server/domain/customer-pack";
import { walletToday } from "@/server/domain/wallet";
import { PRIORITY_LABEL, PRIORITY_ORDER, priorityClassifier, type Priority } from "@/server/domain/queue-priority";

export const metadata = { title: "My Action Queue" };

export default async function QueuePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { session, roles: myRoles } = await requireUser();
  // Employees whose only role is staff applicant have no work queue: take them to their requests.
  const sp = await searchParams;
  const wallet = myRoles.includes("RM") ? await walletToday(db, session.staffId, new Date()) : null;
  const rmAssigned = myRoles.includes("RM")
    ? (await db.query(`SELECT a.id, a.ref, a.customer_name, a.product_label, a.stage, s.full_name AS do_name FROM applications a JOIN staff s ON s.id = a.initiator_id WHERE a.assigned_rm_id = $1 AND a.stage IN ('DRAFT','INITIATOR_CORRECTION') ORDER BY a.updated_at DESC`, [session.staffId])).rows
    : [];
  // Every matching task, grouped by priority (overdue, needs attention, returned, new, other), then paginated here.
  const all = await actionQueue(db, session.staffId, {
    sort: (sp.sort as QueueSort) ?? "waiting",
    dir: sp.dir === "asc" ? "asc" : "desc",
    stage: sp.stage || null,
    role: sp.role || null,
    q: sp.q || null,
    all: true,
  });
  const now = Date.now();
  const classify = await priorityClassifier(db, new Date(now));
  const withPri = all.rows.map((r) => ({ ...r, priority: classify(r) as Priority }));
  const counts = Object.fromEntries(PRIORITY_ORDER.map((p) => [p, withPri.filter((r) => r.priority === p).length])) as Record<Priority, number>;
  const pri = (PRIORITY_ORDER as string[]).includes(sp.pri ?? "") ? (sp.pri as Priority) : null;
  // Without an explicit sort, the most pressing group comes first (stable within the chosen order).
  const ordered = pri ? withPri.filter((r) => r.priority === pri) : sp.sort ? withPri : [...withPri].sort((a, b) => PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority));
  const pageSize = Math.min(Math.max(Number(sp.size ?? 20) || 20, 5), 100);
  const pages = Math.max(1, Math.ceil(ordered.length / pageSize));
  const page = Math.min(Math.max(Number(sp.page ?? 1) || 1, 1), pages);
  const q = { ...all, rows: ordered.slice((page - 1) * pageSize, page * pageSize), total: ordered.length, page, pages, pageSize };
  const priHref = (p: Priority | null) => {
    const u = new URLSearchParams(Object.entries({ ...sp, pri: p ?? undefined, page: undefined }).filter(([, v]) => v) as [string, string][]);
    return `/queue${u.size ? `?${u}` : ""}`;
  };
  const sla = await slaPolicy(db);
  const exceptionIds = new Set((await db.query<{ application_id: string }>("SELECT application_id FROM credit_exceptions WHERE status = 'PENDING_REVIEW'")).rows.map((x) => x.application_id));
  const returnedOnline = await customerReturned(db, q.rows.map((r) => r.application_id));
  const stages = [...new Set(q.facets.map((f) => f.stage))];
  const roles = [...new Set(q.facets.map((f) => f.assignee_role))];
  const filtered = all.total !== all.allTotal;
  const queueValueKobo = withPri.reduce((t, r) => t + BigInt(r.requested_amount_kobo ?? 0), 0n).toString();
  return (
    <>
      <PageHeader
        eyebrow="Work"
        title="My Action Queue"
        intro={
          <>
            {q.allTotal} item{q.allTotal === 1 ? "" : "s"} assigned to you across all your roles.
            {filtered && ` Showing ${q.total} matching the filters.`}
          </>
        }
      />
      {/* At a glance: what is waiting, what is late, what came back, and the value in hand. */}
      <TileRow label="Your queue at a glance">
        <StatTile tone="yellow" icon={<Inbox />} label="Waiting for you" value={withPri.length} hint={counts.NEW ? `${counts.NEW} new` : "Across all your roles"} href={priHref(null)} />
        <StatTile tone="red" icon={<AlarmClock />} label="Past service time" value={counts.OVERDUE} hint={counts.OVERDUE ? "Open these first" : "Nothing overdue"} href={counts.OVERDUE ? priHref("OVERDUE") : undefined} />
        <StatTile tone="blue" icon={<RotateCcw />} label="Returned or needs attention" value={counts.RETURNED + counts.URGENT} hint={`${counts.RETURNED} returned · ${counts.URGENT} need attention`} />
        <StatTile tone="green" icon={<Banknote />} label="Value in your queue" value={formatKobo(queueValueKobo)} hint="Requested amounts" privateValue />
        {wallet && <StatTile tone="violet" icon={<Wallet />} label="Requested today" value={formatKobo(wallet.totalKobo)} hint={`${wallet.count} submitted · open breakdown`} href="/wallet" privateValue />}
      </TileRow>
      {rmAssigned.length > 0 && (
        <section className="card" aria-labelledby="h-rm" style={{ margin: "var(--space-4) 0" }}>
          <h2 id="h-rm">Assigned to you as Relationship Manager</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Delight Officer requests waiting for your credit proposal and business-visit evidence.</p>
          <ul className="small">
            {rmAssigned.map((r: { id: string; ref: string; customer_name: string; product_label: string; do_name: string }) => (
              <li key={r.id}>
                <Link href={`/requests/${r.id}/edit`}>{r.ref}</Link> · {r.customer_name} · {r.product_label} · from {r.do_name}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="qtools">
        <nav className="seg" aria-label="Priority">
          <Link href={priHref(null)} aria-current={!pri ? "page" : undefined}>
            All <span className="c">{withPri.length}</span>
          </Link>
          {PRIORITY_ORDER.filter((p) => counts[p] > 0 || pri === p).map((p) => (
            <Link key={p} href={priHref(p)} aria-current={pri === p ? "page" : undefined}>
              {PRIORITY_LABEL[p]} <span className={`c${p === "OVERDUE" ? " hot" : ""}`}>{counts[p]}</span>
            </Link>
          ))}
        </nav>
        <form className="qfilters" method="get" role="search" aria-label="Filter queue">
          {pri && <input type="hidden" name="pri" value={pri} />}
          <label htmlFor="q" className="sr-only">Request ID or customer</label>
          <input id="q" name="q" type="search" defaultValue={sp.q ?? ""} placeholder="Request ID or customer" />
          <label htmlFor="stage" className="sr-only">Stage</label>
          <select id="stage" name="stage" defaultValue={sp.stage ?? ""}>
            <option value="">All stages</option>
            {stages.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABELS[s as Stage]}
              </option>
            ))}
          </select>
          {roles.length > 1 && (
            <>
              <label htmlFor="role" className="sr-only">Role</label>
              <select id="role" name="role" defaultValue={sp.role ?? ""}>
                <option value="">All my roles</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r as Role] ?? r}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor="sort" className="sr-only">Sort by</label>
          <select id="sort" name="sort" defaultValue={sp.sort ?? ""}>
            <option value="">Most pressing first</option>
            <option value="waiting">Longest waiting</option>
            <option value="amount">Largest amount</option>
            <option value="customer">Customer name</option>
            <option value="ref">Request ID</option>
            <option value="stage">Stage</option>
          </select>
          <input type="hidden" name="dir" value={sp.sort === "customer" || sp.sort === "ref" || sp.sort === "stage" ? "asc" : "desc"} />
          <button className="btn">
            <Search className="icon" aria-hidden="true" />
            Apply
          </button>
          {filtered && (
            <Link className="btn btn-ghost" href="/queue">
              Clear
            </Link>
          )}
        </form>
      </div>
      <section className="qlist" aria-label="Items awaiting your action">
        {q.rows.length > 0 && (
          <div className="qhead" aria-hidden="true">
            <span />
            <span>Request</span>
            <span>Amount</span>
            <span>Stage</span>
            <span>Waiting</span>
            <span>What to do</span>
            <span />
          </div>
        )}
        {q.rows.length === 0 && (
          <p className="qempty">
            <Inbox className="icon" aria-hidden="true" />
            {filtered || pri ? "No items match these filters." : "You're all caught up. New requests that need you will appear here."}
          </p>
        )}
        {q.rows.map((r) => {
          const href = r.href;
          const waited = now - new Date(r.assigned_at).getTime();
          const st = slaStatus(r.assigned_at, new Date(now), sla);
          const span = st ? st.due.getTime() - new Date(r.assigned_at).getTime() : 0;
          const pct = st ? (st.overdue ? 100 : Math.min(100, Math.max(4, (waited / Math.max(1, span)) * 100))) : 0;
          const tone = st?.overdue ? "over" : pct >= 70 ? "warn" : "ok";
          return (
            <Link key={r.task_id} href={href} className={`qrow t-${tone}`} aria-label={`Open ${r.ref} for ${r.customer_name ?? "customer"}: ${STAGE_LABELS[r.stage as Stage]}, waiting ${formatDuration(waited)}${st?.overdue ? ", overdue" : ""}`}>
              <span className="sla" aria-hidden="true" />
              <span className="who">
                <Avatar name={r.customer_name} size={38} />
                <span className="who-text">
                <b>{r.customer_name ?? "Customer not entered yet"}</b>
                <span className="tnum">{r.ref}</span>
                <span className="flags">
                  {r.suspended && <span className="badge badge-red">Suspended</span>}
                  {r.photo_skipped && <span className="badge badge-warn">Business photo not uploaded</span>}
                  {r.intel_exception && <span className="badge badge-warn">ARAF Intelligence exception</span>}
                  {exceptionIds.has(r.application_id) && <span className="badge badge-red">Credit score exception</span>}
                  {r.priority === "URGENT" && <span className="badge badge-warn">Needs attention</span>}
                  {r.priority === "RETURNED" && <span className="badge badge-yellow">Returned</span>}
                  {r.priority === "NEW" && <span className="badge badge-blue">New</span>}
                  {returnedOnline.has(r.application_id) && <span className="badge badge-green">Signed by the customer online</span>}
                </span>
                </span>
              </span>
              <span className="amt">
                <span className="tnum" data-private="">{formatKobo(r.requested_amount_kobo)}</span>
                {r.product_label && <small>{r.product_label}</small>}
              </span>
              <span className="stg">
                <StageChip stage={r.stage} />
                <small>as {ROLE_LABELS[r.assignee_role as Role] ?? r.assignee_role}</small>
              </span>
              <span className="wait">
                <span className="tnum">
                  {formatDuration(waited)}
                  {st?.overdue ? " · overdue" : ""}
                </span>
                <span className="meter" title={st ? `Service time ends ${formatLagos(st.due)}` : undefined}>
                  <i style={{ width: `${pct}%` }} />
                </span>
              </span>
              <span className="todo">{r.required_action}</span>
              <span className="go">
                <span className={`btn btn-sm${st?.overdue ? " btn-primary" : ""}`}>
                  Open <ArrowRight className="icon" aria-hidden="true" />
                </span>
              </span>
            </Link>
          );
        })}
      </section>
      <nav className="pagination" aria-label="Queue pages">
        <span className="small muted">
          Page {q.page} of {q.pages}
        </span>
        {q.page > 1 && (
          <Link className="btn btn-sm" href={pageHref("/queue", sp, q.page - 1)}>
            Previous
          </Link>
        )}
        {q.page < q.pages && (
          <Link className="btn btn-sm" href={pageHref("/queue", sp, q.page + 1)}>
            Next
          </Link>
        )}
      </nav>
    </>
  );
}
