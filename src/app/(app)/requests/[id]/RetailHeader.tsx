import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, Clock, FileText, Gauge, ShieldCheck, User } from "lucide-react";
import { db } from "@/server/db";
import { getCase } from "@/server/domain/views";
import { stageLabel, type Stage } from "@/server/domain/stages";
import { formatKobo } from "@/server/money";
import { formatDuration, formatLagos } from "@/server/time";
import { insuranceFundingQuote, insuranceInstruction, handledByDesk } from "@/server/domain/insurance";
import type { AffordabilityOutput } from "@/server/domain/affordability";
import { RETAIL_MILESTONES } from "./RetailCase";
import { pct as fmtPct } from "@/lib/percent";

type Case = Awaited<ReturnType<typeof getCase>>;
type Task = NonNullable<Case["openTask"]>;
const ic = { className: "icon", "aria-hidden": true } as const;
/** Short names under the progress bars (same order as RETAIL_MILESTONES). */
const SHORT = ["Start", "Business", "Credit", "Offer", "Booking", "After", "Done"];
const ENDED = ["REJECTED", "WITHDRAWN", "EXPIRED", "COMPLETED", "CLOSED"];

/**
 * The top of a retail request page: one dark card with who, how much and where the request is,
 * then the officer's next step and three quick tiles (documents, Takaful, DSR). Every figure is read
 * from the request; nothing here is an estimate.
 */
export async function RetailHeader({
  c,
  myTask,
  current,
  stopped,
  rejectedAt,
  actions,
  docsHref,
}: {
  c: Case;
  myTask: Task | null;
  current: number;
  stopped: boolean;
  rejectedAt: number;
  actions: ReactNode;
  docsHref: string;
}) {
  const app = c.app;
  const data = (c.version?.data ?? c.working?.data ?? {}) as { tenorMonths?: number | null };
  const prelim = (
    await db.query<{ outputs: AffordabilityOutput }>(
      "SELECT outputs FROM retail_assessments WHERE application_id = $1 AND kind = 'PRELIMINARY' AND superseded_at IS NULL ORDER BY created_at DESC LIMIT 1",
      [app.id],
    )
  ).rows[0]?.outputs;
  const ms = RETAIL_MILESTONES;
  const finished = app.stage === "COMPLETED" || app.stage === "CLOSED";
  const stageIdx = finished ? ms.length - 1 : stopped ? rejectedAt : current;
  const stageName = stopped ? `${stageLabel(app.stage as Stage, app.approval_policy)}` : ms[stageIdx]?.label ?? stageLabel(app.stage as Stage, app.approval_policy);
  const task = c.openTask;
  const waited = task?.assigned_at ? Date.now() - new Date(task.assigned_at).getTime() : 0;

  // Takaful: the 1% the customer must fund. Before final approval it is quoted on the requested amount;
  // once the offer stage is reached it is the instruction on the approved amount.
  const offerReached = c.tasks.some((t: { stage: string }) => t.stage === "OFFER_PREPARATION");
  const ins = offerReached ? await insuranceInstruction(db, app.id) : null;
  const quote = ins ? null : await insuranceFundingQuote(db, app.id);
  const insKobo = ins ? ins.split.totalKobo : quote?.insuranceKobo ?? null;
  const byDesk = ins ? await handledByDesk(db, app.id) : false;
  const insState = !ins
    ? "Customer funds 1% before the insurance is processed"
    : ins.confirmed
      ? `Confirmed by ${ins.confirmed.by}`
      : ins.noFunds
        ? "Stepped down: no money in the customer's account"
        : byDesk
          ? "Don't process it. Just make sure the customer has credited this amount."
          : "You process it on this request";
  const insChip = ins ? (ins.confirmed ? "Confirmed" : ins.noFunds ? "Waiting for funds" : byDesk ? "With the Insurance desk" : "With you") : "To fund";

  const activeDocs = c.documents.filter((d) => !d.superseded_at);
  const ended = ENDED.includes(app.stage);

  return (
    <>
      <section className="rh-hero" aria-label="Request summary">
        <div className="rh-main">
          <div className="rh-meta">
            <h1 className="rh-ref">{app.ref}</h1>
            {app.product_label && <span className="rh-chip">{app.product_label}</span>}
            {app.suspended_at && <span className="rh-chip rh-chip-red">Suspended</span>}
          </div>
          <p className="rh-customer">{app.customer_name || "Customer not entered yet"}</p>
          <div>
            <span className="rh-label">Requested</span>
            <span className="rh-amount tnum" data-private="">{formatKobo(app.requested_amount_kobo)}</span>
          </div>
          <div className="rh-facts">
            {data.tenorMonths ? <span>{data.tenorMonths} months</span> : null}
            {prelim?.structureLabel ? <span>{prelim.structureLabel}{prelim.rateLabel ? ` ${prelim.rateLabel.split(" · ")[0]}` : ""}</span> : null}
            {prelim?.proposedMonthlyDisplay ? <span data-private="">{prelim.proposedMonthlyDisplay} / month</span> : null}
          </div>
          {actions && <div className="rh-actions">{actions}</div>}
        </div>
        <div className={`rh-stage${stopped ? " is-stopped" : ""}`}>
          <span className="rh-eyebrow">{stopped ? app.stage.replace(/_/g, " ") : finished ? "COMPLETED" : `STAGE ${stageIdx + 1} OF ${ms.length}`}</span>
          <h2>{stageName}</h2>
          <ol className="rh-bars" aria-label="Request progress">
            {ms.map((m, i) => {
              const state = finished || i < stageIdx ? "done" : i === stageIdx ? (stopped ? "stopped" : "current") : "";
              return (
                <li key={m.label} className={state} aria-current={state === "current" ? "step" : undefined} title={m.label}>
                  <span className="sr-only">{m.label}{state === "done" ? " (complete)" : state === "current" ? " (current)" : state === "stopped" ? " (stopped here)" : " (not started)"}</span>
                </li>
              );
            })}
          </ol>
          <div className="rh-bar-labels" aria-hidden="true">
            {ms.map((m, i) => (
              <span key={m.label} className={i === stageIdx ? "on" : ""}>{SHORT[i] ?? m.label}</span>
            ))}
          </div>
          {task && (
            <div className="rh-who">
              <span><User {...ic} /> {myTask ? "With you" : `With ${task.assignee_name ?? "the Super Admin for assignment"}`} · {stageLabel(task.stage as Stage, app.approval_policy)}</span>
              {task.assigned_at && <span><Clock {...ic} /> Since {formatLagos(task.assigned_at)} · {formatDuration(waited)}</span>}
            </div>
          )}
        </div>
      </section>

      {!ended && (
        <div className="rh-row">
          {myTask ? (
            <section className="rh-next" aria-label="Your next step">
              <span className="rh-eyebrow">Your next step</span>
              <h2>{stageLabel(myTask.stage as Stage, app.approval_policy)}</h2>
              <p>{myTask.required_action}</p>
              <a className="rh-btn" href="#your-action">
                Go to your action <ArrowRight {...ic} />
              </a>
            </section>
          ) : task ? (
            <section className="rh-next is-waiting" aria-label="Current step">
              <span className="rh-eyebrow">Current step</span>
              <h2>{stageLabel(task.stage as Stage, app.approval_policy)}</h2>
              <p>{task.required_action}</p>
              <p className="rh-small">Actions are available only to the assigned officer.</p>
            </section>
          ) : null}
          <div className="rh-tiles">
            <Link className="rh-tile rh-lav" href={docsHref}>
              <span className="rh-ic"><FileText {...ic} /></span>
              <span className="rh-tl">Documents</span>
              <span className="rh-tf tnum">{activeDocs.length}</span>
              <span className="rh-tc">on file · open the Documents tab</span>
            </Link>
            {insKobo !== null && (
              <div className="rh-tile rh-mint">
                <span className="rh-ic"><ShieldCheck {...ic} /></span>
                <span className="rh-tl">Takaful insurance</span>
                <span className="rh-tf tnum" data-private="">{formatKobo(insKobo)}</span>
                <span className="rh-tag">{insChip}</span>
                <span className="rh-tc">{insState}</span>
              </div>
            )}
            <div className="rh-tile rh-peach">
              <span className="rh-ic"><Gauge {...ic} /></span>
              <span className="rh-tl">Preliminary DSR</span>
              <span className="rh-tf tnum">{prelim?.dsr ? `${fmtPct(prelim.dsr.percent)}%` : "—"}</span>
              <span className="rh-tc">{prelim?.dsr ? (prelim.dsr.maxPercent ? (prelim.dsr.pass ? `Within the ${prelim.dsr.maxPercent}% threshold` : `Above the ${prelim.dsr.maxPercent}% threshold`) : "No threshold configured") : "No preliminary assessment yet"}</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
