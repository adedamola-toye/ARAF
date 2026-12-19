/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, Check } from "lucide-react";
import { requireUser } from "../../../../_lib/auth";
import { db } from "@/server/db";
import { DomainError } from "@/server/errors";
import { getCase } from "@/server/domain/views";
import { isEnabled } from "@/server/domain/switches";
import { companionFor } from "@/server/domain/araf-team";
import { insuranceSettings } from "@/server/domain/insurance";
import { loadRetailState } from "@/server/domain/retail";
import { stageLabel, type Stage } from "@/server/domain/stages";
import { formatKobo } from "@/server/money";
import shell from "@/components/journey/journey.module.css";
import s from "@/components/journey/screens.module.css";

export const metadata = { title: "Request sent" };

const time = (d: Date) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" }).format(new Date(d));

/** The close-out after Submit, as agreed (j14): what was sent, where it is now and what happens next. */
export default async function Sent({ params }: { params: Promise<{ id: string }> }) {
  const { ctx, session } = await requireUser();
  const { id } = await params;
  let c;
  try {
    c = await getCase(ctx, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const app = c.app;
  if (app.initiator_id !== session.staffId || app.workflow !== "RETAIL") redirect(`/requests/${id}`);
  const held = !!(app as { analysis_hold?: unknown }).analysis_hold;
  // Not submitted (for example the page was reopened after the request came back): go to the request.
  if (!held && app.stage === "DRAFT") redirect(`/requests/${id}`);
  const { data } = await loadRetailState(db, id);
  const name = (app.applicant_type === "LIMITED" ? data.companyName : data.businessName || data.customerName) || app.ref;
  const first = app.applicant_type === "LIMITED" ? null : (data.customerName ?? "").trim().split(/\s+/)[0] || null;
  const amount = data.requestedAmountKobo ? formatKobo(data.requestedAmountKobo).replace(/\.00$/, "") : null;
  const ins = await insuranceSettings(db);
  const insurance = ins?.enabled && data.requestedAmountKobo ? formatKobo(Math.round((data.requestedAmountKobo * ins.total_bp) / 10_000)).replace(/\.00$/, "") : null;
  const myName = (await db.query<{ full_name: string }>("SELECT full_name FROM staff WHERE id = $1", [session.staffId])).rows[0]?.full_name ?? "";
  const parts = myName.trim().split(/\s+/).filter(Boolean);
  const me = { short: parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : (parts[0] ?? ""), initials: parts.slice(0, 2).map((x) => x[0]).join("").toUpperCase() };
  const companion = (await isEnabled(db, "ARAF_TEAM")) ? await companionFor(db, session.staffId) : null;
  const journeyOn = await isEnabled(db, "ARAF_JOURNEY");
  const submittedAt = (await db.query<{ at: Date }>("SELECT occurred_at AS at FROM audit_events WHERE application_id = $1 AND action IN ('SUBMISSION_HELD_FOR_ANALYSIS','REQUEST_SUBMITTED','REQUEST_RESUBMITTED') ORDER BY occurred_at DESC LIMIT 1", [id])).rows[0]?.at ?? app.updated_at;
  const now = held ? "ARAF analysis" : stageLabel(app.stage as Stage, app.approval_policy);
  const path = held || app.stage === "TEAM_LEAD_REVIEW" ? [now, "Team Lead", "Unit Head", "Credit review", "Divisional Head"].filter((x, n, a) => a.indexOf(x) === n).slice(0, 4) : [now];
  const where = held
    ? "ARAF is analysing the bank statements. It goes to your Team Lead as soon as the credit memo is ready, or comes back to you if something needs your attention."
    : `It is now at ${now}. You'll be told the moment anything comes back to you.`;
  return (
    <div className={shell.root}>
      <header className={shell.top}>
        <img className={shell.logo} src="/email/alternative-bank-logo.png" alt="The Alternative Bank" />
        <ol className={shell.steps} aria-label="Steps">
          {[...(c.app.customer_profile === "SALARY_EARNER" ? ["Documents", "Affordability"] : ["Documents", "Affordability", "Proposal"]), "Submit"].map((x) => (
            <li key={x} className={shell.done}>
              <span className={shell.flat}>
                <i>
                  <Check aria-hidden="true" />
                </i>
                {x}
              </span>
            </li>
          ))}
        </ol>
        <span className={s.who}>
          {me.short} <b>{me.initials}</b>
        </span>
      </header>
      <section className={s.sent} aria-labelledby="sent-h">
        <div>
          <span className={`${s.badge} ${s.bMint}`}>
            <Check aria-hidden="true" /> Submitted · {time(submittedAt)}
          </span>
          <h1 id="sent-h">
            Request sent!
            {amount && (
              <>
                <br />
                <b>{amount}</b> for {name}.
              </>
            )}
          </h1>
          <p>
            {app.ref}. {where}
            {insurance && first ? ` Remind ${first} to fund ${insurance} for Takaful.` : insurance ? ` Remind the customer to fund ${insurance} for Takaful.` : ""}
          </p>
          <div className={s.path}>
            {path.map((x, n) => (
              <div key={x} className={n === 0 ? s.now : undefined}>
                <span>{["NOW", "NEXT", "THEN", "FINAL"][n]}</span>
                {x}
              </div>
            ))}
          </div>
          <div className={s.sentBtns}>
            <Link href={journeyOn ? "/journey/new" : "/requests/new"} className={s.sentGold}>
              Start another request <ArrowRight size={16} aria-hidden="true" style={{ verticalAlign: -3 }} />
            </Link>
            <Link href={`/requests/${id}`} className={s.sentGhost}>
              Track this request
            </Link>
          </div>
        </div>
        {companion && (
          <div className={s.sentArt}>
            <img src={companion.portrait_path} alt="" />
          </div>
        )}
      </section>
    </div>
  );
}
