/**
 * The bank's DSR calculator (DSR_CALCULATOR_WITH_SAMPLES_OF_APPROVALS.xlsx), reproduced by the affordability
 * engine. The workbook's approved samples are the expected results; the calculator itself starts blank.
 *  - Income used for DSR = salary (or average monthly turnover) + other verified monthly income.
 *  - Net facility = proposed facility amount − security deposit.
 *  - Flat: total markup = net × annual markup × tenor ÷ 12; monthly = (net + markup) ÷ tenor.
 *  - Reducing balance: monthly = PMT(annual markup ÷ 12, tenor, net).
 *  - DSR = (existing monthly obligations + proposed monthly repayment) ÷ income used; PASS when ≤ the benchmark.
 */
import { describe, expect, it } from "vitest";
import { computeAffordability, type AffordabilityInput, type AssessmentRules } from "@/server/domain/affordability";
import type { DsrDenominator, RateConvention } from "@/server/domain/products";

const N = (naira: number) => Math.round(naira * 100);

function rules(o: { convention: RateConvention; ratePercent: string; benchmark: string; denominator?: DsrDenominator }): AssessmentRules {
  return {
    configId: "workbook",
    configVersion: 1,
    productCode: "ALT_POWER",
    profile: "SALARIED",
    structure: "MURABAHA",
    dsrMaxPercent: o.benchmark,
    denominator: o.denominator ?? "VERIFIED_MONTHLY_NET_SALARY",
    dsrExceptionAllowed: false,
    dsrExceptionApproverRole: null,
    principalTurnoverCap: { applies: false, maxPercent: null },
    maxAmountKobo: N(50_000_000),
    minAmountKobo: null,
    maxTenorMonths: 60,
    minTenorMonths: null,
    inflowRecognitionPercent: "100",
    eligibleApplicantTypes: ["INDIVIDUAL"],
    ratePercent: o.ratePercent,
    rateConvention: o.convention,
    insuranceBearer: "NOT_APPLICABLE",
    equityContribution: { applies: false, minPercent: null },
  };
}

function input(o: { amount: number; deposit?: number; tenor: number; income: number; other?: number; existing?: number }): AffordabilityInput {
  return {
    kind: "PRELIMINARY",
    applicantType: "INDIVIDUAL",
    incomeBasisKobo: N(o.income),
    incomeBasisNote: "",
    statementFrom: null,
    statementTo: null,
    evidenceDocumentIds: [],
    existingObligations: o.existing ? [{ lender: "Existing obligations", facilityType: "Other", monthlyRepaymentKobo: N(o.existing), outstandingKobo: null }] : [],
    principalKobo: N(o.amount),
    tenorMonths: o.tenor,
    proposedMonthlyObligationKobo: null,
    turnoverForCapKobo: null,
    assetCostKobo: null,
    equityContributionKobo: null,
    charges: [],
    firstDueDate: null,
    securityDepositKobo: o.deposit ? N(o.deposit) : null,
    otherIncomeKobo: o.other ? N(o.other) : null,
  };
}

const monthlyNaira = (out: ReturnType<typeof computeAffordability>) => Number(out.proposedMonthlyExact!.n) / Number(out.proposedMonthlyExact!.d) / 100;

describe("DSR calculator: the workbook's approved samples", () => {
  const samples: [string, RateConvention, string, Parameters<typeof input>[0], number, number][] = [
    // name, convention, annual markup %, inputs, expected monthly repayment (₦), expected DSR (%)
    ["AltMall, flat, 24 months", "FLAT_PER_ANNUM", "25", { amount: 3_200_000, tenor: 24, income: 850_000 }, 200_000, 23.53],
    ["AltPower, flat, 12 months", "FLAT_PER_ANNUM", "20", { amount: 400_000, tenor: 12, income: 122_071.88 }, 40_000, 32.77],
    ["AltMall, flat, with existing obligations", "FLAT_PER_ANNUM", "25", { amount: 673_920, tenor: 24, income: 736_132.33, existing: 176_566.42 }, 42_120, 29.71],
    ["AltPower, reducing balance, security deposit", "REDUCING_BALANCE", "36", { amount: 1_500_000, deposit: 300_000, tenor: 24, income: 222_816.41 }, 70_856.9, 31.8],
    ["AltMobile, reducing balance, 12 months", "REDUCING_BALANCE", "39", { amount: 720_000, tenor: 12, income: 300_000 }, 73_416.38, 24.47],
    ["AltMall, flat, 12 months, existing obligations", "FLAT_PER_ANNUM", "25", { amount: 830_000, tenor: 12, income: 1_721_193.11, existing: 348_230 }, 86_458.33, 25.26],
  ];
  for (const [name, convention, rate, inp, monthly, dsr] of samples) {
    it(name, () => {
      const out = computeAffordability(rules({ convention, ratePercent: rate, benchmark: "33.3" }), input(inp));
      expect(monthlyNaira(out)).toBeCloseTo(monthly, 2);
      expect(Number(out.dsr!.percent)).toBeCloseTo(dsr, 1);
      expect(out.dsr!.pass).toBe(true);
      expect(out.result).toBe("PASS");
      expect(out.guidance).toBe("Proceed to Submit for Review");
    });
  }

  it("AltPower on turnover: ₦20m less a ₦4m deposit, reducing balance at 36% over 24 months", () => {
    const out = computeAffordability(rules({ convention: "REDUCING_BALANCE", ratePercent: "36", benchmark: "10", denominator: "AVERAGE_MONTHLY_BUSINESS_TURNOVER" }), input({ amount: 20_000_000, deposit: 4_000_000, tenor: 24, income: 15_968_504.17 }));
    expect(monthlyNaira(out)).toBeCloseTo(944_758.66, 2);
    expect(out.netFinancedKobo).toBe(N(16_000_000));
    expect(Number(out.dsr!.percent)).toBeCloseTo(5.92, 1);
    expect(out.result).toBe("PASS");
  });

  it("other verified income adds to the income used, and a DSR above the benchmark asks for a deposit or a longer tenor", () => {
    const tight = computeAffordability(rules({ convention: "REDUCING_BALANCE", ratePercent: "39", benchmark: "33.3" }), input({ amount: 720_000, tenor: 12, income: 200_000 }));
    expect(tight.dsr!.pass).toBe(false);
    expect(tight.guidance).toMatch(/Increase security deposit or extend tenor/);
    const helped = computeAffordability(rules({ convention: "REDUCING_BALANCE", ratePercent: "39", benchmark: "33.3" }), input({ amount: 720_000, tenor: 12, income: 200_000, other: 50_000 }));
    expect(helped.dsr!.denominatorKobo).toBe(N(250_000));
    expect(Number(helped.dsr!.percent)).toBeCloseTo((73_416.38 / 250_000) * 100, 1);
  });

  it("a security deposit can never reach the principal", () => {
    const out = computeAffordability(rules({ convention: "FLAT_PER_ANNUM", ratePercent: "25", benchmark: "33.3" }), input({ amount: 500_000, deposit: 500_000, tenor: 12, income: 300_000 }));
    expect(out.checks.find((c) => c.rule === "Security deposit below the principal")?.pass).toBe(false);
    expect(out.result).not.toBe("PASS");
  });
});
