import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import type { InsuranceInstruction } from "@/server/domain/insurance";
import { CopyText } from "@/components/CopyText";
import { UploadPanel } from "@/components/UploadPanel";
import { ClosingConfirmations } from "./ClosingConfirmations";
import { CONFIRMATION_TEXT, CHECKLIST_LABELS } from "@/server/domain/closing-checklist";

/** The Takaful insurance instruction and the initiator's confirmation. ARAF does not move money. */
export function InsuranceCard({ ins, canConfirm, showRequestLink = false }: { ins: InsuranceInstruction; canConfirm: boolean; showRequestLink?: boolean }) {
  const s = ins.settings;
  const done = !!ins.confirmed;
  return (
    <section className={`insurance-card${done ? " is-done" : ""}`} id="insurance" aria-labelledby={`ins-${ins.applicationId}`}>
      <div className="ins-head">
        <span className="ins-icon" aria-hidden="true">
          <ShieldCheck className="icon" />
        </span>
        <div style={{ minWidth: 0 }}>
          <p className="eyebrow" style={{ margin: 0 }}>{done ? "Insurance confirmed" : "Important · insurance to process"}</p>
          <h3 id={`ins-${ins.applicationId}`} style={{ margin: "2px 0 0" }}>
            Takaful insurance · {ins.customer}
            {showRequestLink && (
              <>
                {" "}
                <Link href={`/requests/${ins.applicationId}#insurance`} className="small mono">
                  {ins.ref}
                </Link>
              </>
            )}
          </h3>
        </div>
        <span className="ins-total">
          {formatKobo(ins.split.totalKobo)}
          <small>of {formatKobo(ins.approvedKobo)} approved</small>
        </span>
      </div>
      <ol className="ins-steps">
        <li>
          <b>Debit {formatKobo(ins.split.totalKobo)}</b> ({s.total_bp / 100}% of the approved amount) from the customer&apos;s AltBank account{" "}
          {ins.customerAccount ? (
            <b className="mono">
              {ins.customerAccount.number} ({ins.customerAccount.name})
            </b>
          ) : (
            <span className="pill pill-yellow">not yet recorded: add it under the customer&apos;s repayment account</span>
          )}{" "}
          and credit the funds to <b className="mono">{s.collections_account_no}</b> – {s.collections_account_name}.
        </li>
        <li>
          From the {s.collections_account_name} <span className="mono">{s.collections_account_no}</span>, <b>transfer {formatKobo(ins.split.partnerKobo)}</b> ({s.partner_bp / 100}% of the approved amount) to the insurance partner:
          <dl className="ins-acct">
            <div><dt>Account name</dt><dd>{s.partner_account_name}</dd></div>
            <div><dt>Bank</dt><dd>{s.partner_bank}</dd></div>
            <div><dt>Account number</dt><dd className="mono">{s.partner_account_no}</dd></div>
          </dl>
        </li>
        <li>
          <b>Transfer the remaining balance of {formatKobo(ins.split.remainderKobo)}</b> ({(s.total_bp - s.partner_bp) / 100}% of the approved amount) to account <b className="mono">{s.remainder_account_no}</b> <span className="pill pill-red">Mandatory</span>
        </li>
      </ol>
      <p className="small" style={{ margin: "0 0 4px" }}>We would appreciate your prompt assistance and confirmation once the transactions have been completed.</p>
      <p className="small" style={{ margin: 0 }}>
        <b>Narration:</b> <span className="mono">{ins.narration}</span>
      </p>
      <div className="ins-evidence">
        <p className="small" style={{ margin: "0 0 6px" }}>
          <b>Evidence of payment</b>{" "}
          {ins.evidence.length ? (
            ins.evidence.map((e) => (
              <span key={e.id} className="pill pill-green" style={{ marginRight: 6 }}>
                {e.filename} · {formatLagos(e.at)}
              </span>
            ))
          ) : (
            <span className="pill pill-yellow">Required before you confirm</span>
          )}
        </p>
        {canConfirm && !done && <UploadPanel compact applicationId={ins.applicationId} title="Upload evidence of payment" categories={[{ code: "INSURANCE_PAYMENT_EVIDENCE", label: "Evidence of Takaful insurance payment" }]} />}
      </div>
      <div className="ins-foot">
        <CopyText text={ins.text} />
        <span className="small muted">ARAF does not move money. Arrange the transactions, upload the evidence, then confirm here.</span>
      </div>
      <ClosingConfirmations
        title={null}
        applicationId={ins.applicationId}
        canEdit={canConfirm}
        items={[{ code: "INSURANCE_TRANSACTIONS", label: CHECKLIST_LABELS.INSURANCE_TRANSACTIONS, text: CONFIRMATION_TEXT.INSURANCE_TRANSACTIONS, required: true, by: ins.confirmed?.by ?? null, at: ins.confirmed ? formatLagos(ins.confirmed.at) : null }]}
      />
    </section>
  );
}
