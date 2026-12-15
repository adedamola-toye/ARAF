import Link from "next/link";
import { requireUser } from "../../_lib/auth";
import { db } from "@/server/db";
import { initiatorRequests } from "@/server/domain/views";
import { type Stage } from "@/server/domain/stages";
import { ROLE_LABELS, type Role, INITIATOR_ROLES, RETAIL_INITIATOR_ROLES } from "@/server/domain/roles";
import { formatKobo } from "@/server/money";
import { formatDuration, formatLagos } from "@/server/time";
import { REMINDER_MIN_AGE_MS } from "@/server/domain/workflow";
import { ReminderButton } from "./[id]/CaseClient";
import { PageHeader } from "@/components/PageHeader";
import { StageChip, WaitChip } from "@/components/Status";
import { AlarmClock, ArrowRight, Banknote, ClipboardList, FilePen, FilePlus2, Route } from "lucide-react";
import { Avatar, StatTile, Steps, TileRow } from "@/components/ui/Tiles";
import { JOURNEY, journeyStep } from "@/lib/journey";

export const metadata = { title: "View Progress" };

export default async function Progress() {
  const { session, roles } = await requireUser();
  const rows = await initiatorRequests(db, session.staffId);
  const isInitiator = [...INITIATOR_ROLES, ...RETAIL_INITIATOR_ROLES].some((r) => roles.includes(r));
  const now = Date.now();
  const drafts = rows.filter((r) => r.status === "DRAFT");
  const live = rows.filter((r) => r.status !== "DRAFT");
  const ENDED = ["REJECTED", "WITHDRAWN", "EXPIRED", "CLOSED", "COMPLETED"];
  const open = live.filter((r) => !ENDED.includes(r.status) && !ENDED.includes(r.stage));
  const waitedOf = (r: (typeof rows)[number]) => (r.assigned_at ? now - new Date(r.assigned_at).getTime() : 0);
  const longWait = open.filter((r) => waitedOf(r) > 24 * 3600_000).length;
  const openKobo = open.reduce((t, r) => t + BigInt(r.requested_amount_kobo ?? 0), 0n).toString();
  return (
    <>
      <PageHeader
        eyebrow="Work"
        title="View Progress"
        intro="Requests you initiated: current owner, stage and time waiting. Open a request for its full handoff history."
        actions={
          isInitiator && (
            <Link className="btn btn-primary" href="/requests/new">
              <FilePlus2 className="icon" aria-hidden="true" /> New Financing Request
            </Link>
          )
        }
      />
      <TileRow label="Your requests at a glance">
        <StatTile tone="blue" icon={<Route />} label="In progress" value={open.length} hint={`${live.length} submitted in total`} />
        <StatTile tone="red" icon={<AlarmClock />} label="Waiting over a day" value={longWait} hint={longWait ? "Consider a reminder" : "Everything is moving"} />
        <StatTile tone="green" icon={<Banknote />} label="Value in progress" value={formatKobo(openKobo)} hint="Requested amounts" privateValue />
        <StatTile tone="yellow" icon={<FilePen />} label="Saved drafts" value={drafts.length} hint={drafts.length ? "Continue below" : "No drafts"} href={drafts.length ? "#drafts" : undefined} />
      </TileRow>

      {drafts.length > 0 && (
        <section aria-labelledby="drafts">
          <div className="section-head">
            <h2 id="drafts">Saved drafts</h2>
            <span className="count">{drafts.length}</span>
          </div>
          {/* The six most recent drafts are shown; the rest open on request so the page stays short. */}
          <div className="draft-grid">
            {drafts.slice(0, 6).map((d) => (
              <Link key={d.id} className="draft-card" href={`/requests/${d.id}/edit`}>
                <Avatar name={d.customer_name || "Draft"} size={34} />
                <span className="who">
                  <b>{d.customer_name || "Unnamed draft"}</b>
                  <span className="sub">
                    <span className="mono">{d.ref}</span>
                    {d.product_label ? ` · ${d.product_label}` : ""}
                  </span>
                  <span className="sub">Last saved {formatLagos(d.updated_at)}</span>
                </span>
                <span className="go" aria-hidden="true">
                  Continue <ArrowRight className="icon" />
                </span>
              </Link>
            ))}
          </div>
          {drafts.length > 6 && (
            <details className="more-drafts">
              <summary className="small">Show all {drafts.length} drafts</summary>
              <div className="draft-grid">
                {drafts.slice(6).map((d) => (
              <Link key={d.id} className="draft-card" href={`/requests/${d.id}/edit`}>
                <Avatar name={d.customer_name || "Draft"} size={34} />
                <span className="who">
                  <b>{d.customer_name || "Unnamed draft"}</b>
                  <span className="sub">
                    <span className="mono">{d.ref}</span>
                    {d.product_label ? ` · ${d.product_label}` : ""}
                  </span>
                  <span className="sub">Last saved {formatLagos(d.updated_at)}</span>
                </span>
                <span className="go" aria-hidden="true">
                  Continue <ArrowRight className="icon" />
                </span>
              </Link>
                ))}
              </div>
            </details>
          )}
        </section>
      )}

      <section aria-labelledby="h-live">
        <div className="section-head">
          <h2 id="h-live">Submitted requests</h2>
          <span className="count">{live.length}</span>
        </div>
        {live.length === 0 ? (
          <p className="qempty">
            <ClipboardList className="icon" aria-hidden="true" />
            No submitted requests yet.
          </p>
        ) : (
          <ul className="item-list">
            {live.map((r) => {
              const waited = waitedOf(r);
              const ended = ["REJECTED", "WITHDRAWN", "EXPIRED"].includes(r.status) || ["REJECTED", "WITHDRAWN", "EXPIRED"].includes(r.stage);
              return (
                <li key={r.id} className="item-card offer-card">
                  <Avatar name={r.customer_name} />
                  <span className="who">
                    <Link className="card-link" href={`/requests/${r.id}?tab=history`}>
                      <b>{r.customer_name ?? "Customer not entered yet"}</b>
                    </Link>
                    <span className="sub">
                      <span className="mono">{r.ref}</span>
                      {r.product_label ? ` · ${r.product_label}` : ""}
                      {r.entered_at ? ` · in this stage since ${formatLagos(r.entered_at)}` : ""}
                    </span>
                  </span>
                  <span className="amount" data-private="">
                    {formatKobo(r.requested_amount_kobo)}
                    <small>requested</small>
                  </span>
                  <span className="acts">
                    {r.owner_id && r.owner_id !== session.staffId && !ended ? (
                      waited > REMINDER_MIN_AGE_MS ? <ReminderButton applicationId={r.id} /> : <span className="small muted">Reminder after 6h</span>
                    ) : null}
                    <Link className="btn btn-sm" href={`/requests/${r.id}?tab=history`}>
                      Open <ArrowRight className="icon" aria-hidden="true" />
                    </Link>
                  </span>
                  <span className="mid">
                    {ended ? <StageChip stage={r.stage as Stage} status={r.status} /> : <Steps steps={[...JOURNEY]} current={journeyStep(r.stage, r.returned_from)} />}
                    <span className="sub owner-line">
                      {r.owner_name ? (
                        <>
                          With <b>{r.owner_name}</b>
                          {r.owner_role ? ` (${ROLE_LABELS[r.owner_role as Role]})` : ""}
                        </>
                      ) : r.task_id ? (
                        <span className="pill pill-red">Awaiting assignment</span>
                      ) : (
                        <StageChip stage={r.stage as Stage} status={r.status} />
                      )}
                      {r.assigned_at && !ended ? <WaitChip ms={waited} label={formatDuration(waited)} /> : null}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}
