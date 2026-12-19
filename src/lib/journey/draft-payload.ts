/**
 * The retail draft as the save action expects it. Shared by the full form and the one-step journey so both save
 * exactly the same data the same way.
 */
export interface DraftState {
  t: Record<string, string>;
  money: Record<string, string>;
  tenor: string;
  years: string;
  structure: string;
  obligations: { lender: string; facilityType: string; monthly: string; outstanding: string }[];
  salary: { month: string; amount: string }[];
  consents: { code: string; granted: boolean; recordedAt: string | null }[];
  rep: { bankName: string; accountNumber: string; accountName: string; branch: string; townCity: string };
  directors: { id: string | null; fullName: string; bvn: string; masked?: string }[];
  bvn: string;
  tin: string;
}

export function buildRetailPayload(s: DraftState, lockVersion: number): string {
  const t = s.t;
  return JSON.stringify({
    data: {
      daoCode: t.daoCode,
      branchCode: t.branchCode,
      customerName: t.customerName,
      businessName: t.businessName,
      companyName: t.companyName,
      registrationNumber: t.registrationNumber,
      phone: t.phone,
      email: t.email,
      businessAddress: t.businessAddress,
      deliveryAddress: t.deliveryAddress,
      employerName: t.employerName,
      employmentConfirmationRef: t.employmentConfirmationRef,
      jobTitle: t.jobTitle,
      employmentStatus: t.employmentStatus,
      salaryFrequency: t.salaryFrequency,
      employmentStartDate: t.employmentStartDate,
      businessSector: t.businessSector,
      purpose: t.purpose,
      assetDescription: t.assetDescription,
      incomeBasisNote: t.incomeBasisNote,
      vendorId: t.vendorId || null,
      vendorAccountId: t.vendorAccountId || null,
      outletLocationId: t.outletLocationId || null,
      originationLocationId: t.originationLocationId || null,
      assignedRmId: t.assignedRmId || null,
      consents: s.consents.map((c) => ({ ...c, recordedAt: c.granted ? (c.recordedAt ?? new Date().toISOString()) : null })),
    },
    money: s.money,
    obligations: s.obligations,
    salaryHistory: s.salary,
    directors: s.directors.map((d) => ({ id: d.id, fullName: d.fullName, bvn: d.bvn })),
    bvn: s.bvn,
    tin: s.tin,
    structure: s.structure,
    tenor: s.tenor,
    yearsInOperation: s.years,
    repayment: s.rep,
    expectedLockVersion: lockVersion,
  });
}
