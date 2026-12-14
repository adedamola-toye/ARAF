import Link from "next/link";
import { ArrowLeft, Check, ChevronRight, Clock3, ExternalLink, ShieldAlert } from "lucide-react";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import type { InsuranceInstruction } from "@/server/domain/insurance";
import { CopyText } from "@/components/CopyText";
import { UploadPanel } from "@/components/UploadPanel";
import { Avatar } from "@/components/ui/Tiles";
import { ClosingConfirmations } from "../requests/[id]/ClosingConfirmations";
import { NoFundsForm } from "../requests/[id]/InsuranceActions";
import { CONFIRMATION_TEXT, CHECKLIST_LABELS } from "@/server/domain/closing-checklist";

const pctOf = (bp: number) => `${(bp / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}%`;

type Status = "todo" | "held" | "done";
const STATUS_LABEL: Record<Status, string> = { todo: "To process", held: "Stepped down", done: "Confirmed" };

/** One request on the desk: a single row card with the customer and the insurance amount. Tap to open the steps. */
export function DeskTile({ id, customer, amountKobo, status }: { id: string; customer: string; amountKobo: number; status: Status }) {
  return (
    <Link href={`/insurance-desk/${id}`} className={`ins3-row is-${status}`}>
      <Avatar name={customer} size={44} />
      <span className="ins3-row-name">
        {customer}
        {status !== "todo" ? <span className={`ins3-chip is-${status}`}>{STATUS_LABEL[status]}</span> : null}
      </span>
      <span className="ins3-row-amt">{formatKobo(amountKobo)}</span>
      <ChevronRight className="icon ins3-row-go" aria-hidden="true" />
    </Link>
  );
}

/** A labelled value (account numbers, names, narration). */
function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="ins3-field">
      <span className="ins3-field-label">{label}</span>
      <span className={`ins3-field-value${mono ? " mono" : ""}`}>{value}</span>
    </div>
  );
}

/** The whole instruction as plain text, ready to paste into an e-mail: exactly what the Copy button copies. */
export function emailInstruction(ins: InsuranceInstruction): string {
  return [
    `Subject: Takaful insurance – ${ins.customer} – ${ins.ref}`,
    "",
    "Dear Team,",
    "",
    `Kindly process the Takaful insurance for ${ins.customer} (${ins.ref}), approved amount ${formatKobo(ins.approvedKobo)}:`,
    "",
    ins.text,
    "",
    "Thank you.",
  ].join("\n");
}

function Step({ n, title, amount, state, children }: { n: number; title: string; amount?: number; state?: "done" | "next" | "idle"; children: React.ReactNode }) {
  return (
    <li className={`ins3-step is-${state ?? "idle"}`}>
      <span className="ins3-step-n" aria-hidden="true">
        {state === "done" ? <Check className="icon" /> : n}
      </span>
      <div className="ins3-step-card">
        <div className="ins3-step-head">
          <h3>
            <span className="sr-only">Step {n}: </span>
            {title}
          </h3>
          {amount !== undefined ? <span className="ins3-step-amt">{formatKobo(amount)}</span> : null}
        </div>
        <div className="ins3-step-body">{children}</div>
      </div>
    </li>
  );
}

/** The full instruction for one request, as five steps done in order. ARAF does not move money. */
export function DeskDetail({ ins, facts, canAct }: { ins: InsuranceInstruction; facts: { product: string; rm: string | null; approved: string; waiting: string | null }; canAct: boolean }) {
  const s = ins.settings;
  const done = !!ins.confirmed;
  const held = !done && !!ins.noFunds;
  const status: Status = done ? "done" : held ? "held" : "todo";
  const hasEvidence = ins.evidence.length > 0;
  return (
    <div className="ins3-detail">
      <Link href="/insurance-desk" className="ins3-back">
        <ArrowLeft className="icon" aria-hidden="true" /> Insurance desk
      </Link>

      <section className={`ins3-hero is-${status}`} aria-label="Request">
        <div className="ins3-hero-who">
          <Avatar name={ins.customer} size={48} />
          <div>
            <span className={`ins3-chip is-${status}`}>{STATUS_LABEL[status]}</span>
            <h1>{ins.customer}</h1>
            <p className="mono">{ins.ref}</p>
          </div>
        </div>
        <div className="ins3-hero-fig">
          <span className="ins3-hero-label">{done ? "Debited" : "Amount to debit"}</span>
          <span className="ins3-hero-amt">{formatKobo(ins.split.totalKobo)}</span>
          <span className="ins3-hero-sub">
            {pctOf(s.total_bp)} of {formatKobo(ins.approvedKobo)} approved
          </span>
        </div>
        <dl className="ins3-hero-facts">
          <div>
            <dt>Product</dt>
            <dd>{facts.product}</dd>
          </div>
          <div>
            <dt>RM</dt>
            <dd>{facts.rm ?? "—"}</dd>
          </div>
          <div>
            <dt>Approved</dt>
            <dd>{facts.approved}</dd>
          </div>
          <div>
            <dt>{done ? "Confirmed" : "Waiting"}</dt>
            <dd>{done ? formatLagos(ins.confirmed!.at) : (facts.waiting ?? "—")}</dd>
          </div>
        </dl>
        <Link href={`/requests/${ins.applicationId}`} className="ins3-hero-link">
          Open the full request <ExternalLink className="icon" aria-hidden="true" />
        </Link>
      </section>

      {held && (
        <div className="ins3-alert" role="status">
          <ShieldAlert className="icon" aria-hidden="true" />
          <div>
            <b>Stepped down: no money in the customer&apos;s account.</b>
            <p>
              {formatLagos(ins.noFunds!.at)}
              {ins.noFunds!.by ? ` by ${ins.noFunds!.by}` : ""}. The RM has been told. When the money is there, do the steps below; the request resumes by itself once you confirm.
            </p>
          </div>
        </div>
      )}
      {done && (
        <div className="ins3-alert is-ok" role="status">
          <Check className="icon" aria-hidden="true" />
          <div>
            <b>Insurance confirmed.</b>
            <p>
              {ins.confirmed!.by ? `By ${ins.confirmed!.by}, ` : ""}
              {formatLagos(ins.confirmed!.at)}. Upload the Noor Takaful certificate in step 4 when the insurer issues it.
            </p>
          </div>
        </div>
      )}

      <section className="ins3-email" aria-labelledby="ins3-email-h">
        <div className="ins3-email-head">
          <div>
            <h2 id="ins3-email-h">Instruction for e-mail</h2>
            <p>Copy it and paste it into your e-mail as it is. Nothing to edit.</p>
          </div>
          <CopyText text={emailInstruction(ins)} label="Copy instruction" />
        </div>
        <pre className="ins3-email-text">{emailInstruction(ins)}</pre>
      </section>

      <h2 className="ins3-h2">{done ? "What was done" : "Do these in order"}</h2>
      <ol className="ins3-steps">
        <Step n={1} title="Debit the customer's account" amount={ins.split.totalKobo} state={done ? "done" : "next"}>
          {ins.customerAccount ? (
            <Field label="From (customer)" value={ins.customerAccount.number} mono />
          ) : (
            <p className="ins3-warn">The customer&apos;s AltBank account number is not on ARAF yet. Find it in the core banking system or open the full request.</p>
          )}
          {ins.customerAccount ? <Field label="Account name" value={ins.customerAccount.name} /> : null}
          <Field label="To" value={s.collections_account_no} mono />
          <Field label="Account name" value={s.collections_account_name} />
          <Field label="Narration" value={ins.narration} mono />
        </Step>
        <Step n={2} title={`Pay ${pctOf(s.partner_bp)} to Noor Takaful`} amount={ins.split.partnerKobo} state={done ? "done" : "idle"}>
          <Field label="To" value={s.partner_account_no} mono />
          <Field label="Account name" value={s.partner_account_name} />
          <Field label="Bank" value={s.partner_bank} />
        </Step>
        <Step n={3} title="Transfer the remaining balance" amount={ins.split.remainderKobo} state={done ? "done" : "idle"}>
          <Field label="From" value={s.collections_account_name} />
          <Field label="To" value={s.remainder_account_no} mono />
          <p className="ins3-note">Mandatory. Steps 2 and 3 add up to the full {formatKobo(ins.split.totalKobo)} debited in step 1.</p>
        </Step>
        <Step n={4} title="Upload the evidence" state={hasEvidence && (done ? !!ins.certificate : true) ? "done" : "idle"}>
          <div className="ins3-docs">
            <span className={`ins3-doc${hasEvidence ? " is-ok" : ""}`}>
              {hasEvidence ? <Check className="icon" aria-hidden="true" /> : <Clock3 className="icon" aria-hidden="true" />}
              <span>
                <b>Evidence of payment</b>
                <small>{hasEvidence ? `${ins.evidence.length} file${ins.evidence.length === 1 ? "" : "s"} · ${formatLagos(ins.evidence.at(-1)!.at)}` : "Needed before you confirm"}</small>
              </span>
            </span>
            <span className={`ins3-doc${ins.certificate ? " is-ok" : ""}`}>
              {ins.certificate ? <Check className="icon" aria-hidden="true" /> : <Clock3 className="icon" aria-hidden="true" />}
              <span>
                <b>Noor Takaful certificate</b>
                <small>{ins.certificate ? `On file · ${formatLagos(ins.certificate.at)}` : "When the insurer issues it"}</small>
              </span>
            </span>
          </div>
          {canAct && (
            <UploadPanel
              compact
              applicationId={ins.applicationId}
              title="Upload a file"
              categories={[
                ...(done ? [] : [{ code: "INSURANCE_PAYMENT_EVIDENCE", label: "Evidence of payment" }]),
                { code: "INSURANCE_SIGNED", label: "Noor Takaful certificate (The Alternative Bank as first-loss payee)" },
              ]}
            />
          )}
        </Step>
        <Step n={5} title="Confirm" state={done ? "done" : hasEvidence ? "next" : "idle"}>
          <ClosingConfirmations
            title={null}
            applicationId={ins.applicationId}
            canEdit={canAct}
            items={[{ code: "INSURANCE_TRANSACTIONS", label: CHECKLIST_LABELS.INSURANCE_TRANSACTIONS, text: CONFIRMATION_TEXT.INSURANCE_TRANSACTIONS, required: true, by: ins.confirmed?.by ?? null, at: ins.confirmed ? formatLagos(ins.confirmed.at) : null }]}
          />
          {!done && <p className="ins3-note">Once you confirm, insurance is cleared for this request and it carries on towards disbursement.</p>}
        </Step>
      </ol>

      {canAct && !done && !held && (
        <section className="ins3-problem" aria-label="No money to debit">
          <div>
            <h2>No money in the customer&apos;s account?</h2>
            <p>Step the request down. It pauses, the RM is told to get the customer to fund the account, and it resumes when you confirm.</p>
          </div>
          <NoFundsForm applicationId={ins.applicationId} />
        </section>
      )}
      <p className="ins3-foot">ARAF does not move money. Make the transactions in the core banking system, upload the evidence, then confirm here.</p>
    </div>
  );
}
