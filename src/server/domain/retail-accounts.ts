/**
 * Read the customer repayment account and the disbursement ledger account recorded by the initiator / RM
 * on a retail request. Kept in one place so every reviewer, the Pre-disbursement Officer and the Disbursement
 * Officers read the same submitted values (including the older customer_account_number fallback).
 */
export interface RetailAccountSource {
  repayment_account?: unknown;
  customer_account_number?: string | null;
  disbursement_ledger_account?: string | null;
}

export interface RetailRepaymentAccountView {
  bankName: string | null;
  accountNumber: string | null;
  accountName: string | null;
  branch: string | null;
  townCity: string | null;
}

export interface RetailAccountsView {
  repayment: RetailRepaymentAccountView | null;
  customerAccountNumber: string | null;
  disbursementLedgerAccount: string | null;
}

function text(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function repaymentObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function retailAccountsView(app: RetailAccountSource): RetailAccountsView {
  const raw = repaymentObject(app.repayment_account);
  const storedNumber = text(raw?.accountNumber);
  const customerNumber = text(app.customer_account_number) ?? storedNumber;
  const fields = {
    bankName: text(raw?.bankName),
    accountNumber: storedNumber ?? customerNumber,
    accountName: text(raw?.accountName),
    branch: text(raw?.branch),
    townCity: text(raw?.townCity),
  };
  const hasRepayment = Object.values(fields).some(Boolean);
  return {
    repayment: hasRepayment ? fields : null,
    customerAccountNumber: customerNumber,
    disbursementLedgerAccount: text(app.disbursement_ledger_account),
  };
}
