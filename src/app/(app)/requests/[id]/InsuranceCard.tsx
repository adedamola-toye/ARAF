import Link from "next/link";
import { Check, Clock3, FileCheck2, ShieldCheck, ShieldAlert } from "lucide-react";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import type { InsuranceInstruction } from "@/server/domain/insurance";
import { CopyText } from "@/components/CopyText";
import { UploadPanel } from "@/components/UploadPanel";
import { Avatar } from "@/components/ui/Tiles";
import { ClosingConfirmations } from "./ClosingConfirmations";
import { CONFIRMATION_TEXT, CHECKLIST_LABELS } from "@/server/domain/closing-checklist";
import { CustomerFundedButton, FundingAdviceConfirm, NoFundsForm } from "./InsuranceActions";

const pctOf = (bp: number) => `${(bp / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}%`;

/** One instruction step: number, what to do and where, and the amount in its own right-aligned column. */
function Step({ n, title, amount, children, tag }: { n: number; title: string; amount: number; children?: React.ReactNode; tag?: string }) {
  return (
    <li className="ins2-step">
      <span className="ins2-num" aria-hidden="true">
        {n}
      </span>
      <div className="ins2-step-body">
        <p className="ins2-step-title">
          {title}
          {tag ? <span className="ins2-tag">{tag}</span> : null}
        </p>
        {children ? <div className="ins2-step-sub">{children}</div> : null}
      </div>
      <span className="ins2-amt">{formatKobo(amount)}</span>
    </li>
  );
}

/** A small status tile ("pocket"): payment evidence, certificate. */
function Pocket({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className={`ins2-pocket${ok ? " is-ok" : ""}`}>
      <span className="ins2-pocket-ic" aria-hidden="true">
        {ok ? <Check className="icon" /> : <Clock3 className="icon" />}
      </span>
      <span className="ins2-pocket-txt">
        <span className="ins2-pocket-label">{label}</span>
        <span className="ins2-pocket-value">{value}</span>
      </span>
    </div>
  );
}

/** The Takaful insurance instruction, worked by the Insurance desk. ARAF does not move money. */
export function InsuranceCard({ ins, canConfirm, showRequestLink = false, stepDown = true }: { ins: InsuranceInstruction; canConfirm: boolean; showRequestLink?: boolean; stepDown?: boolean }) {
  const s = ins.settings;
  const done = !!ins.confirmed;
  const held = !done && !!ins.noFunds;
  const status = done ? "Confirmed" : held ? "Stepped down" : "To process";
  return (
    <section className={`ins2-card${done ? " is-done" : held ? " is-held" : ""}`} id="insurance" aria-labelledby={`ins-${ins.applicationId}`}>
      <header className="ins2-head">
        <Avatar name={ins.customer} size={44} />
        <div className="ins2-who">
          <span className={`ins2-status${done ? " ok" : held ? " held" : ""}`}>{status}</span>
          <h3 id={`ins-${ins.applicationId}`}>{ins.customer}</h3>
          <p className="ins2-meta">
            {showRequestLink ? (
              <Link href={`/requests/${ins.applicationId}#insurance`} className="mono">
                {ins.ref}
              </Link>
            ) : (
              <span className="mono">{ins.ref}</span>
            )}{" "}
            · Takaful insurance
          </p>
        </div>
        <div className="ins2-figure">
          <span className="ins2-figure-label">To debit</span>
          <span className="ins2-figure-value">{formatKobo(ins.split.totalKobo)}</span>
          <span className="ins2-figure-sub">
            {pctOf(s.total_bp)} of {formatKobo(ins.approvedKobo)}
          </span>
        </div>
      </header>

      {held && (
        <div className="ins2-alert">
          <ShieldAlert className="icon" aria-hidden="true" />
          <span>
            Stepped down {formatLagos(ins.noFunds!.at)}
            {ins.noFunds!.by ? ` by ${ins.noFunds!.by}` : ""}: no money in the customer&apos;s account. When the funds are there, debit, transfer and confirm below; the request resumes by itself.
          </span>
        </div>
      )}

      <ol className="ins2-steps">
        <Step n={1} title="Debit the customer's AltBank account" amount={ins.split.totalKobo}>
          {ins.customerAccount ? (
            <>
              From <b className="mono">{ins.customerAccount.number}</b> ({ins.customerAccount.name})
            </>
          ) : (
            <span className="ins2-missing">Customer account not yet recorded on ARAF</span>
          )}{" "}
          to <b className="mono">{s.collections_account_no}</b> · {s.collections_account_name}
        </Step>
        <Step n={2} title={`Transfer ${pctOf(s.partner_bp)} to the insurance partner`} amount={ins.split.partnerKobo}>
          <dl className="ins2-acct">
            <div>
              <dt>Account name</dt>
              <dd>{s.partner_account_name}</dd>
            </div>
            <div>
              <dt>Bank</dt>
              <dd>{s.partner_bank}</dd>
            </div>
            <div>
              <dt>Account number</dt>
              <dd className="mono">{s.partner_account_no}</dd>
            </div>
          </dl>
        </Step>
        <Step n={3} title="Transfer the remaining balance" amount={ins.split.remainderKobo} tag="Mandatory">
          From {s.collections_account_name} to <b className="mono">{s.remainder_account_no}</b>
        </Step>
      </ol>
      <div className="ins2-total">
        <span>Total debited</span>
        <span className="ins2-amt">{formatKobo(ins.split.totalKobo)}</span>
      </div>

      <div className="ins2-narr">
        <span className="ins2-narr-label">Narration</span>
        <span className="mono ins2-narr-value">{ins.narration}</span>
        <CopyText text={ins.text} />
      </div>

      <div className="ins2-pockets">
        <Pocket label="Evidence of payment" value={ins.evidence.length ? `${ins.evidence.length} file${ins.evidence.length === 1 ? "" : "s"} · ${formatLagos(ins.evidence.at(-1)!.at)}` : "Required before you confirm"} ok={ins.evidence.length > 0} />
        <Pocket label="Noor Takaful certificate" value={ins.certificate ? `On file · ${formatLagos(ins.certificate.at)}` : "Upload when the insurer issues it"} ok={!!ins.certificate} />
      </div>

      {canConfirm && (
        <UploadPanel
          compact
          applicationId={ins.applicationId}
          title={done ? "Upload the Noor Takaful certificate" : "Upload the insurance evidence"}
          categories={[
            ...(done ? [] : [{ code: "INSURANCE_PAYMENT_EVIDENCE", label: "Evidence of Takaful insurance payment" }]),
            { code: "INSURANCE_SIGNED", label: "Noor Takaful certificate (The Alternative Bank as first-loss payee)" },
          ]}
        />
      )}

      <div className="ins2-confirm">
        <ClosingConfirmations
          title={null}
          applicationId={ins.applicationId}
          canEdit={canConfirm}
          items={[{ code: "INSURANCE_TRANSACTIONS", label: stepDown ? CHECKLIST_LABELS.INSURANCE_TRANSACTIONS : "Takaful insurance confirmed", text: CONFIRMATION_TEXT.INSURANCE_TRANSACTIONS, required: true, by: ins.confirmed?.by ?? null, at: ins.confirmed ? formatLagos(ins.confirmed.at) : null }]}
        />
        {canConfirm && stepDown && !done && !held && <NoFundsForm applicationId={ins.applicationId} />}
      </div>
      <p className="ins2-foot">ARAF does not move money. Make the transactions, upload the evidence, then confirm here.</p>
    </section>
  );
}

/**
 * What the RM sees after final approval: the Insurance desk processes the insurance; the RM's only part is making sure
 * the customer has credited the insurance amount into their AltBank account.
 */
export function InsuranceNotice({ ins }: { ins: InsuranceInstruction }) {
  const done = !!ins.confirmed;
  const held = !done && !!ins.noFunds;
  return (
    <section className={`ins2-card ins2-compact${done ? " is-done" : held ? " is-held" : ""}`} id="insurance" aria-labelledby={`insn-${ins.applicationId}`}>
      <header className="ins2-head">
        <span className="ins2-badge" aria-hidden="true">
          {done ? <ShieldCheck className="icon" /> : held ? <ShieldAlert className="icon" /> : <ShieldCheck className="icon" />}
        </span>
        <div className="ins2-who">
          <span className={`ins2-status${done ? " ok" : held ? " held" : ""}`}>{done ? "Insurance confirmed" : held ? "Stepped down" : "With the Insurance desk"}</span>
          <h3 id={`insn-${ins.applicationId}`}>Takaful insurance</h3>
        </div>
      </header>
      <div className="ins2-hero-figure">
        <span className="ins2-figure-label">{done ? "Debited" : "Customer must have in their AltBank account"}</span>
        <span className="ins2-figure-value">{formatKobo(ins.split.totalKobo)}</span>
        <span className="ins2-figure-sub">
          {pctOf(ins.settings.total_bp)} of {formatKobo(ins.approvedKobo)} approved
          {ins.customerAccount ? (
            <>
              {" "}
              · account <span className="mono">{ins.customerAccount.number}</span>
            </>
          ) : null}
        </span>
      </div>
      {done ? (
        <p className="ins2-line">
          <Check className="icon" aria-hidden="true" /> Confirmed by {ins.confirmed!.by}, {formatLagos(ins.confirmed!.at)}. Nothing for you to do.
        </p>
      ) : held ? (
        <>
          <div className="ins2-alert">
            <ShieldAlert className="icon" aria-hidden="true" />
            <span>
              On {formatLagos(ins.noFunds!.at)} the Insurance desk found no money in the account. The request is on hold and will not be treated until the customer credits <b>{formatKobo(ins.split.totalKobo)}</b>.
            </span>
          </div>
          <p className="ins2-line">Ask the customer to fund the account now, then tell the desk. The request resumes as soon as the desk confirms.</p>
          <CustomerFundedButton applicationId={ins.applicationId} />
        </>
      ) : (
        <ul className="ins2-points">
          <li>
            <b>Do not process the insurance.</b> The Insurance desk debits it and makes the transfers.
          </li>
          <li>
            <b>Your only part:</b> make sure the customer has credited this amount into their Alternative Bank account.
          </li>
          <li>If the desk finds no money to debit, the request is automatically stepped down and not treated until it is funded.</li>
        </ul>
      )}
    </section>
  );
}

/**
 * From the very start of a request: tell the customer to credit the insurance amount into their AltBank account,
 * confirm it, and know what happens if the money is not there at approval.
 */
export function InsuranceStartBanner({ applicationId, pct, amountKobo, advised }: { applicationId: string; pct: string; amountKobo: number | null; advised: { by: string; at: Date } | null }) {
  const amount = amountKobo ? Math.round((amountKobo * Number(pct)) / 100) : null;
  return (
    <section className={`ins2-banner${advised ? " is-done" : ""}`} aria-labelledby={`inss-${applicationId}`}>
      <div className="ins2-banner-main">
        <span className={`ins2-status${advised ? " ok" : ""}`}>{advised ? "Customer told" : "Do this first · insurance"}</span>
        <h3 id={`inss-${applicationId}`}>Tell the customer to credit {pct}% of the amount requested into their Alternative Bank account</h3>
        <ul className="ins2-points">
          <li>
            <b>Do not process the insurance.</b> You do not debit, transfer or confirm it: the Insurance desk does that after final approval.
          </li>
          <li>
            <b>Your only part</b> is to tell the customer now, so the money is already in their account.
          </li>
          <li>
            <b>Important:</b> once the request is approved, if the Insurance desk finds no money in the account to debit, the request is automatically stepped down and will not be treated until the customer funds it.
          </li>
        </ul>
        {advised ? (
          <p className="ins2-line">
            <Check className="icon" aria-hidden="true" /> Confirmed by {advised.by}, {formatLagos(advised.at)}.
          </p>
        ) : (
          <FundingAdviceConfirm applicationId={applicationId} />
        )}
      </div>
      <div className="ins2-banner-figure">
        <span className="ins2-figure-label">Amount to fund</span>
        <span className="ins2-figure-value">{amount ? formatKobo(amount) : `${pct}%`}</span>
        <span className="ins2-figure-sub">{amountKobo ? `${pct}% of ${formatKobo(amountKobo)} requested` : "of the amount requested"}</span>
      </div>
    </section>
  );
}

/** The desk hero: what is waiting, in one glance. */
export function InsuranceDeskHero({ waiting, held, totalKobo, oldest }: { waiting: number; held: number; totalKobo: number; oldest: string | null }) {
  return (
    <section className="ins2-hero" aria-label="Insurance desk summary">
      <div className="ins2-hero-top">
        <span>
          <FileCheck2 className="icon" aria-hidden="true" /> Insurance desk
        </span>
        <span className="ins2-hero-chip">{waiting ? `${waiting} waiting` : "All clear"}</span>
      </div>
      <span className="ins2-hero-label">Total to debit across waiting requests</span>
      <span className="ins2-hero-value">{formatKobo(totalKobo)}</span>
      <dl className="ins2-hero-stats">
        <div>
          <dt>Waiting</dt>
          <dd>{waiting}</dd>
        </div>
        <div>
          <dt>Stepped down</dt>
          <dd>{held}</dd>
        </div>
        <div>
          <dt>Oldest waiting</dt>
          <dd>{oldest ?? "—"}</dd>
        </div>
      </dl>
    </section>
  );
}
