/**
 * The retail request, one step per screen. The steps are the existing form's sections (the same fields, rules
 * and save path), plus the existing credit check, documents and proposal panels, in the order an RM works.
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

export type StepKind = "FORM" | "CREDIT" | "DOCUMENTS" | "PROPOSAL";
export interface JourneyStepDef {
  id: string;
  label: string;
  kind: StepKind;
  /** The form section shown on this step (FORM and DOCUMENTS steps). */
  section: SectionId | null;
  /** Error keys that belong to this step, for the done or outstanding marks. */
  keys: readonly string[];
  /** Which companion line to use (see stepLine). */
  voice: "customer" | "credit-check" | "work" | "amount" | "vendor" | "repayment" | "affordability" | "documents" | "proposal" | "origination" | "submit";
}

export interface JourneyContext {
  salaryProfile: boolean;
  beneficiaryRequired: boolean;
  showOrigination: boolean;
  proposalRequired: boolean;
}

const sec = (id: SectionId) => SECTIONS.find((s) => s.id === id)!;

/** The steps for this request, in order. Steps that do not apply (no vendor, no proposal) are left out. */
export function journeySteps(c: JourneyContext): JourneyStepDef[] {
  const steps: JourneyStepDef[] = [
    { id: "customer", label: "Customer", kind: "FORM", section: "customer", keys: sec("customer").keys, voice: "customer" },
    { id: "credit-check", label: "Credit check", kind: "CREDIT", section: null, keys: [], voice: "credit-check" },
    { id: "work", label: c.salaryProfile ? "Employment" : "Business", kind: "FORM", section: "work", keys: sec("work").keys, voice: "work" },
    { id: "facility", label: "Facility", kind: "FORM", section: "facility", keys: sec("facility").keys, voice: "amount" },
  ];
  if (c.beneficiaryRequired) steps.push({ id: "vendor", label: "Vendor", kind: "FORM", section: "beneficiary", keys: sec("beneficiary").keys, voice: "vendor" });
  steps.push(
    { id: "repayment", label: "Repayment account", kind: "FORM", section: "repayment", keys: sec("repayment").keys, voice: "repayment" },
    { id: "affordability", label: "Affordability", kind: "FORM", section: "affordability", keys: sec("affordability").keys, voice: "affordability" },
    { id: "documents", label: "Documents", kind: "DOCUMENTS", section: "documents", keys: sec("documents").keys, voice: "documents" },
  );
  if (c.proposalRequired) steps.push({ id: "proposal", label: "Proposal", kind: "PROPOSAL", section: null, keys: sec("proposal").keys, voice: "proposal" });
  if (c.showOrigination) steps.push({ id: "origination", label: "Origination", kind: "FORM", section: "origination", keys: sec("origination").keys, voice: "origination" });
  steps.push({ id: "review", label: "Submit", kind: "FORM", section: "review", keys: [], voice: "submit" });
  return steps;
}

/** The first step that still has something outstanding (used when a draft is reopened). */
export function firstOutstanding(steps: JourneyStepDef[], errors: Record<string, string>): JourneyStepDef {
  return steps.find((s) => s.keys.length && sectionErrors(errors, s.keys) > 0) ?? steps[steps.length - 1];
}
