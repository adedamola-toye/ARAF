import Link from "next/link";
import { ArrowLeft, Check, ChevronRight, ExternalLink, ShieldAlert } from "lucide-react";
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

/** One request on the desk: copy the e-mail instruction, upload the evidence and confirm; or step it down. ARAF does not move money. */
export function DeskDetail({ ins, facts, canAct, canUpload = canAct, canConfirm = canAct }: { ins: InsuranceInstruction; facts: { product: string; rm: string | null; approved: string; waiting: string | null }; canAct: boolean; canUpload?: boolean; canConfirm?: boolean }) {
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
              {ins.noFunds!.by ? ` by ${ins.noFunds!.by}` : ""}. The RM has been told. When the money is there, send the instruction, upload the evidence and confirm; the request resumes by itself.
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
              {formatLagos(ins.confirmed!.at)}. Upload the Noor Takaful certificate below when the insurer issues it.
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

      <section className="ins3-box" aria-labelledby="ins3-up-h">
        <div className="ins3-box-head">
          <h2 id="ins3-up-h">{done ? "Upload the Noor Takaful certificate" : "Upload evidence of payment"}</h2>
          <span className={`ins3-chip ${hasEvidence ? "is-done" : ""}`}>{hasEvidence ? `${ins.evidence.length} file${ins.evidence.length === 1 ? "" : "s"} uploaded` : "Not uploaded yet"}</span>
        </div>
        {canUpload && (
          <UploadPanel
            compact
            applicationId={ins.applicationId}
            title="Choose the file"
            categories={[
              ...(done ? [] : [{ code: "INSURANCE_PAYMENT_EVIDENCE", label: "Evidence of payment" }]),
              { code: "INSURANCE_SIGNED", label: "Noor Takaful certificate (when the insurer issues it)" },
            ]}
          />
        )}
        <ClosingConfirmations
          title={null}
          applicationId={ins.applicationId}
          canEdit={canConfirm}
          items={[{ code: "INSURANCE_TRANSACTIONS", label: CHECKLIST_LABELS.INSURANCE_TRANSACTIONS, text: CONFIRMATION_TEXT.INSURANCE_TRANSACTIONS, required: true, by: ins.confirmed?.by ?? null, at: ins.confirmed ? formatLagos(ins.confirmed.at) : null }]}
        />
      </section>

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
