/**
 * ARAF calculates affordability (switch ARAF_STATEMENT_DSR). When on, the preliminary DSR uses the figures ARAF read
 * from the customer's bank statements, not figures typed by the RM:
 *   - income: the product's DSR basis taken from the statements (salary, turnover, net cash inflow or annual inflow);
 *   - existing obligations: facility repayments detected in the statements;
 *   - principal-to-turnover cap: adjusted monthly inflow × 12;
 *   - this facility's repayment: calculated from the product terms.
 * What the RM may still add is what the statements cannot show and is declared as such: other verified income
 * (with evidence) and a security deposit. Existing obligations from the credit bureau are added when that feed is
 * available. Submission sends the statements for analysis and waits for the result (submission-hold).
 */
import type { Db } from "../db";
import { isEnabled } from "./switches";
import { currentAnalysis } from "./statement-analysis";
import { analysisFreshness, reliableAnalysis } from "./fi-governance";
import { savedIntelligence } from "./financial-intelligence";
import { incomeFor } from "./credit-recommendation";
import { periculumReadiness } from "../integrations/periculum/client";
import type { AffordabilityInput } from "./affordability";
import type { DsrDenominator } from "./products";

export type StatementState = "READY" | "READING" | "NOT_STARTED" | "NO_STATEMENT" | "UNAVAILABLE" | "NEEDS_ATTENTION";

export interface StatementFigures {
  state: StatementState;
  basis: string | null;
  incomeMonthlyKobo: number | null;
  annualInflowKobo: number | null;
  detectedObligationsKobo: number;
  lenders: string[];
  turnoverForCapKobo: number | null;
  months: number;
  /** NEEDS_ATTENTION only: the analysis failed for a vendor-side reason the RM can retry by submitting again. */
  retryable?: boolean;
}

export const statementDsrOn = (q: Db) => isEnabled(q, "ARAF_STATEMENT_DSR");

const EMPTY: Omit<StatementFigures, "state" | "retryable"> = { basis: null, incomeMonthlyKobo: null, annualInflowKobo: null, detectedObligationsKobo: 0, lenders: [], turnoverForCapKobo: null, months: 0 };

/**
 * Categories that mean the statement analysis service could not process the file (or did not finish in time):
 * nothing is wrong with the file the RM uploaded that a replacement would fix, so submitting again retries it.
 * FILE_LIMIT is also retried now: the worker splits an oversized PDF into smaller parts automatically. Categories
 * such as PASSWORD_REQUIRED, ALTERED, NO_TRANSACTIONS or INSUFFICIENT_BALANCE still need the RM to correct or
 * replace the statement.
 */
const RETRYABLE_FAILURES = new Set(["FAILED", "EXPIRED"]);

/** True when a failed analysis only has vendor-side failures that a fresh submission can resolve by itself. */
export async function retryableAnalysisFailure(q: Db, analysisId: string): Promise<boolean> {
  const rows = (
    await q.query<{ status: string; error_category: string | null }>(
      "SELECT status, error_category FROM fi_statements WHERE analysis_id = $1 AND status <> 'DUPLICATE'",
      [analysisId],
    )
  ).rows;
  const blocking = rows.filter((r) => r.status !== "PROCESSED" && r.status !== "REUSED");
  return (
    blocking.length > 0 &&
    blocking.every((r) =>
      r.status === "FAILED"
        ? !r.error_category || RETRYABLE_FAILURES.has(r.error_category)
        : r.status === "REQUIRES_VERIFICATION" && r.error_category === "FILE_LIMIT",
    )
  );
}

export async function statementFigures(q: Db, appId: string, denominator: DsrDenominator | null): Promise<StatementFigures> {
  const has = await q.query("SELECT 1 FROM documents WHERE application_id = $1 AND category = 'BANK_STATEMENT' AND superseded_at IS NULL AND scan_status = 'CLEAN' AND purged_at IS NULL LIMIT 1", [appId]);
  if (!has.rowCount) return { state: "NO_STATEMENT", ...EMPTY };
  const reliable = await reliableAnalysis(q, appId);
  if (reliable) {
    const fi = await savedIntelligence(q, reliable.id);
    if (fi) {
      const inc = incomeFor(fi, denominator);
      return {
        state: "READY",
        basis: inc.basis,
        incomeMonthlyKobo: inc.monthly,
        annualInflowKobo: inc.annual,
        detectedObligationsKobo: fi.obligations.detectedMonthlyKobo ?? 0,
        lenders: fi.obligations.lenders ?? [],
        turnoverForCapKobo: fi.monthly.adjustedInflowKobo !== null ? fi.monthly.adjustedInflowKobo * 12 : null,
        months: fi.assessmentMonths?.length ?? 0,
      };
    }
  }
  const cur = await currentAnalysis(q, appId);
  if (cur && ["QUEUED", "PROCESSING"].includes(cur.status)) return { state: "READING", ...EMPTY };
  if (cur && !(await analysisFreshness(q, cur)).current) {
    // The statements were added, replaced or removed after this analysis: a fresh analysis is needed on submission.
    if (!(await periculumReadiness()).ready) return { state: "UNAVAILABLE", ...EMPTY };
    return { state: "NOT_STARTED", ...EMPTY };
  }
  if (cur && ["PARTIALLY_COMPLETED", "FAILED", "REQUIRES_VERIFICATION"].includes(cur.status))
    return {
      state: "NEEDS_ATTENTION",
      ...EMPTY,
      retryable: ["FAILED", "REQUIRES_VERIFICATION"].includes(cur.status) && (await retryableAnalysisFailure(q, cur.id)),
    };
  if (!(await periculumReadiness()).ready) return { state: "UNAVAILABLE", ...EMPTY };
  return { state: "NOT_STARTED", ...EMPTY };
}

/** The preliminary input with ARAF's statement figures in place of anything the RM typed. */
export function withStatementFigures(base: AffordabilityInput, f: StatementFigures): AffordabilityInput {
  return {
    ...base,
    incomeBasisKobo: f.incomeMonthlyKobo,
    annualInflowKobo: f.annualInflowKobo,
    incomeBasisNote: f.basis ? `From the bank statements: ${f.basis.toLowerCase()}` : "",
    existingObligations: f.detectedObligationsKobo > 0 ? [{ lender: f.lenders.length ? f.lenders.slice(0, 3).join(", ") : "Repayments found in the bank statements", facilityType: "From bank statements", monthlyRepaymentKobo: f.detectedObligationsKobo, outstandingKobo: null }] : [],
    proposedMonthlyObligationKobo: null,
    turnoverForCapKobo: f.turnoverForCapKobo,
  };
}

/** What stops submission until the figures exist, in plain words. */
export function statementBlocker(f: StatementFigures): string | null {
  switch (f.state) {
    case "READY":
      return f.incomeMonthlyKobo === null ? "ARAF could not find the income this product's DSR uses in the bank statements. Upload statements that show it." : null;
    case "READING":
      return "ARAF is reading the bank statements. The request moves on as soon as the credit memo is ready.";
    case "NO_STATEMENT":
      return "Upload the customer's bank statements so ARAF can work out affordability.";
    case "NOT_STARTED":
      return "ARAF works out the DSR from the bank statements when you submit.";
    case "NEEDS_ATTENTION":
      return f.retryable
        ? "ARAF could not process the bank statement this time. Submit again to retry the analysis (large statements are split automatically), or replace the file if it fails again."
        : "ARAF could not read one or more bank statements (for example a password is needed, or the file is too large or has too many pages). Replace or unlock them, then try again.";
    case "UNAVAILABLE":
      return "ARAF can't read bank statements right now, so affordability can't be worked out yet. Your draft is saved.";
  }
}
