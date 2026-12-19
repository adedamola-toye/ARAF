/**
 * The retail request, one step per screen, as agreed. The screens hold the same fields as the full form (same
 * rules, same save path), grouped the way an RM works: who the customer is, their business or employment, the
 * credit check, the facility and the vendor or asset, documents, affordability, the proposal, then submit.
 */

export const SECTIONS = [
  { id: "customer", label: "Customer", keys: ["daoCode", "branchCode", "customerName", "businessName", "companyName", "registrationNumber", "phone", "email", "businessAddress", "bvn", "tin", "directors", "applicantType"] },
  { id: "repayment", label: "Repayment account", keys: ["repaymentBankName", "repaymentAccountNumber", "repaymentAccountName", "repaymentBranch", "repaymentTownCity"] },
  { id: "work", label: "Employment or business", keys: ["employerName", "statedMonthlySalaryKobo", "salaryHistory", "businessSector", "statedMonthlyTurnoverKobo"] },
  { id: "facility", label: "Facility", keys: ["requestedAmountKobo", "tenorMonths", "structure", "purpose", "assetDescription", "assetCostKobo", "deliveryAddress", "equityContributionKobo"] },
  { id: "affordability", label: "Obligations and DSR", keys: ["incomeBasisKobo", "annualInflowKobo", "otherIncomeKobo", "securityDepositKobo", "proposedMonthlyObligationKobo", "turnoverForCapKobo", "obligations"] },
  { id: "beneficiary", label: "Vendor and beneficiary", keys: ["vendorId", "vendorAccountId"] },
  { id: "origination", label: "Origination", keys: ["outletLocationId", "originationLocationId", "assignedRmId", "consent_"] },
  { id: "documents", label: "Documents", keys: ["doc_", "photos"] },
  { id: "proposal", label: "Credit proposal", keys: ["proposal"] },
  { id: "review", label: "Review and submit", keys: [] },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

export function sectionErrors(errors: Record<string, string>, keys: readonly string[]) {
  return Object.keys(errors).filter((k) => keys.some((x) => k === x || k.startsWith(`${x}.`) || (x.endsWith("_") && k.startsWith(x)))).length;
}

export type ScreenId = "customer" | "business" | "employment" | "credit-check" | "amount" | "vendor" | "asset" | "documents" | "affordability" | "proposal" | "submit";
export type StepKind = "FORM" | "CREDIT" | "DOCUMENTS" | "PROPOSAL";

export interface JourneyStepDef {
  id: ScreenId;
  label: string;
  kind: StepKind;
  /** Error keys shown on this screen (for the done or outstanding marks and the inline errors). */
  keys: readonly string[];
  /** Which companion line to use (see stepLine). */
  voice: "customer" | "credit-check" | "work" | "amount" | "vendor" | "repayment" | "affordability" | "documents" | "proposal" | "origination" | "submit";
}

export interface JourneyContext {
  salaryProfile: boolean;
  /** Asset products (vehicle, power system): the asset and dealer come before the amount. */
  assetProduct: boolean;
  beneficiaryRequired: boolean;
  proposalRequired: boolean;
}

const REPAY = ["repaymentBankName", "repaymentAccountNumber", "repaymentAccountName", "repaymentBranch", "repaymentTownCity"];

export function journeySteps(c: JourneyContext): JourneyStepDef[] {
  const s: JourneyStepDef[] = [];
  s.push({ id: "customer", label: "Customer", kind: "FORM", voice: "customer", keys: ["daoCode", "branchCode", "customerName", "companyName", "phone", "email", "bvn", "tin", "directors", "applicantType", ...(c.salaryProfile ? ["businessAddress", "originationLocationId"] : [])] });
  if (c.salaryProfile) s.push({ id: "employment", label: "Employment", kind: "FORM", voice: "work", keys: ["employerName", "statedMonthlySalaryKobo", "salaryHistory", ...REPAY] });
  else s.push({ id: "business", label: "Business", kind: "FORM", voice: "work", keys: ["businessName", "registrationNumber", "businessSector", "businessAddress", "statedMonthlyTurnoverKobo", "originationLocationId", "consent_", ...REPAY] });
  s.push({ id: "credit-check", label: "Credit check", kind: "CREDIT", voice: "credit-check", keys: [] });
  const amount: JourneyStepDef = { id: "amount", label: "Amount", kind: "FORM", voice: "amount", keys: ["requestedAmountKobo", "tenorMonths", "structure", "purpose", "securityDepositKobo", ...(c.assetProduct ? [] : ["equityContributionKobo"])] };
  const vendor: JourneyStepDef = { id: "vendor", label: "Vendor", kind: "FORM", voice: "vendor", keys: ["vendorId", "vendorAccountId"] };
  const asset: JourneyStepDef = { id: "asset", label: c.salaryProfile ? "Asset" : "Asset", kind: "FORM", voice: "vendor", keys: ["assetDescription", "assetCostKobo", "deliveryAddress", "equityContributionKobo", "vendorId", "vendorAccountId"] };
  if (c.assetProduct) s.push(asset, amount);
  else {
    s.push(amount);
    if (c.beneficiaryRequired) s.push(vendor);
  }
  s.push({ id: "documents", label: "Documents", kind: "DOCUMENTS", voice: "documents", keys: ["doc_", "photos"] });
  s.push({ id: "affordability", label: "Affordability", kind: "FORM", voice: "affordability", keys: ["incomeBasisKobo", "annualInflowKobo", "otherIncomeKobo", "proposedMonthlyObligationKobo", "turnoverForCapKobo", "obligations"] });
  if (c.proposalRequired) s.push({ id: "proposal", label: "Proposal", kind: "PROPOSAL", voice: "proposal", keys: ["proposal"] });
  s.push({ id: "submit", label: "Submit", kind: "FORM", voice: "submit", keys: [] });
  return s;
}

/** The first step that still has something outstanding (used when a draft is reopened). */
export function firstOutstanding(steps: JourneyStepDef[], errors: Record<string, string>): JourneyStepDef {
  return steps.find((s) => s.keys.length && sectionErrors(errors, s.keys) > 0) ?? steps[steps.length - 1];
}
