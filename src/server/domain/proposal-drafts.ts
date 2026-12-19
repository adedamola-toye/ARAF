/**
 * ARAF drafts the proposal sections it can state from the request's own saved facts: purpose and terms, existing
 * obligations and repayment source, the DSR inputs, and the vendor. Fixed wording filled from the data, no AI and
 * nothing invented: a section is only drafted when every fact it needs exists. The RM checks and edits each draft;
 * nothing is saved until the RM saves it, and the saved proposal is the RM's.
 */
import type { Db } from "../db";
import { formatKobo } from "../money";
import { loadRetailState, retailReadiness, type ProposalContent } from "./retail";
import { structureLabel } from "./products";

export type DraftKey = "financingPurpose" | "obligationsAndRepaymentSource" | "assessmentInputs" | "vendorAndInvoice";
export const DRAFTABLE: readonly DraftKey[] = ["financingPurpose", "obligationsAndRepaymentSource", "assessmentInputs", "vendorAndInvoice"];

export async function proposalDrafts(q: Db, appId: string, now: Date): Promise<Partial<Record<DraftKey, string>>> {
  const { app, data } = await loadRetailState(q, appId);
  const r = await retailReadiness(q, appId, now);
  const out: Partial<Record<DraftKey, string>> = {};
  const pre = r.preliminary;
  const structure = app.financing_structure ? (r.rules?.structures.find((s) => s.code === app.financing_structure) ?? null) : null;

  if (data.requestedAmountKobo && data.tenorMonths && data.purpose) {
    const terms = structure ? ` under ${structureLabel(structure.code, structure.label)}${structure.ratePercent ? ` at ${structure.ratePercent}%` : ""}` : "";
    const monthly = pre?.proposedMonthlyDisplay ? ` The monthly repayment is ${pre.proposedMonthlyDisplay}.` : "";
    out.financingPurpose = `${app.product_label ?? "Financing"} of ${formatKobo(data.requestedAmountKobo)} over ${data.tenorMonths} months${terms}, to ${data.purpose.replace(/\.$/, "").replace(/^./, (c) => c.toLowerCase())}.${monthly}`;
  }

  if (pre) {
    const source = r.statement?.state === "READY" ? "repayments found in the customer's bank statements" : "the obligations recorded on the request";
    out.obligationsAndRepaymentSource =
      pre.existingMonthlyKobo > 0
        ? `Existing monthly obligations are ${formatKobo(pre.existingMonthlyKobo)}, from ${source}. Repayments will come from the customer's ${app.customer_profile === "SALARY_EARNER" ? "salary" : "business income"}.`
        : `No existing monthly obligations were found in ${r.statement?.state === "READY" ? "the customer's bank statements" : "the request"}. Repayments will come from the customer's ${app.customer_profile === "SALARY_EARNER" ? "salary" : "business income"}.`;
  }

  if (pre?.dsr && pre.dsr.percent) {
    const from = r.statement?.state === "READY" ? `ARAF read ${r.statement.months} months of bank statements. ` : "";
    out.assessmentInputs = `${from}Income used for DSR: ${pre.dsr.denominatorLabel.toLowerCase()} of ${formatKobo(pre.dsr.denominatorKobo)} a month. DSR is ${pre.dsr.percent}% against a limit of ${pre.dsr.maxPercent ?? r.rules?.dsr.maxPercent ?? "the product's"}%.`;
  }

  // ARAF reads the statements when the RM submits: until then these two sections say where the figures will be.
  const atSubmit = r.statement?.state === "NOT_STARTED" || r.statement?.state === "READING";
  const source = app.customer_profile === "SALARY_EARNER" ? "salary" : "business income";
  if (atSubmit && !out.obligationsAndRepaymentSource) out.obligationsAndRepaymentSource = `Existing facility repayments are read from the customer's bank statements when the request is submitted and recorded in the ARAF credit memo. Repayments will come from the customer's ${source}.`;
  if (atSubmit && !out.assessmentInputs) out.assessmentInputs = "ARAF works out the income used for the DSR and the DSR itself from the customer's bank statements when the request is submitted, and records them in the ARAF credit memo.";

  if (r.beneficiary) {
    out.vendorAndInvoice = `Payment goes to ${r.beneficiary.vendorName}, ${r.beneficiary.institutionName} account ending ${r.beneficiary.accountNumber.slice(-4)}, from the approved vendor register.`;
  }
  return out;
}

/** Fill empty sections with ARAF's drafts; anything the RM has written is left exactly as it is. */
export function withDrafts(content: Partial<ProposalContent>, drafts: Partial<Record<DraftKey, string>>) {
  const filled: Partial<ProposalContent> = { ...content };
  const drafted: DraftKey[] = [];
  for (const k of DRAFTABLE) {
    if (!(content[k] ?? "").trim() && drafts[k]) {
      filled[k] = drafts[k];
      drafted.push(k);
    }
  }
  return { content: filled, drafted };
}
