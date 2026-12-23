import { retailAccountsView, type RetailAccountSource, type RetailAccountsView } from "@/server/domain/retail-accounts";

/** The customer's repayment account as submitted on the request. */
export function RepaymentAccountValue({ accounts }: { accounts: RetailAccountsView }) {
  const ra = accounts.repayment;
  if (!ra || (!ra.accountNumber && !ra.bankName && !ra.accountName)) return <span className="muted">Not recorded yet</span>;
  return (
    <>
      <span className="mono">{[ra.bankName, ra.accountNumber].filter(Boolean).join(" · ") || "—"}</span>
      {ra.accountName ? <> · {ra.accountName}</> : null}
      {ra.branch || ra.townCity ? <div className="small muted">{[ra.branch, ra.townCity].filter(Boolean).join(", ")}</div> : null}
    </>
  );
}

/** The disbursement ledger account as submitted on the request. */
export function LedgerAccountValue({ accounts }: { accounts: RetailAccountsView }) {
  if (!accounts.disbursementLedgerAccount) return <span className="muted">Not recorded yet</span>;
  return <span className="mono">{accounts.disbursementLedgerAccount}</span>;
}

/** Compact summary shown in the action panel for reviewers, the PDO and the Disbursement Officers. */
export function RetailAccountsSummary({ app, title = "Submitted accounts" }: { app: RetailAccountSource; title?: string }) {
  const accounts = retailAccountsView(app);
  return (
    <div className="summary-box small">
      <p className="eyebrow">{title}</p>
      <dl className="review-list" style={{ margin: 0 }}>
        <div>
          <dt>Customer repayment account</dt>
          <dd>
            <RepaymentAccountValue accounts={accounts} />
          </dd>
        </div>
        <div>
          <dt>Disbursement ledger account</dt>
          <dd>
            <LedgerAccountValue accounts={accounts} />
          </dd>
        </div>
      </dl>
    </div>
  );
}
