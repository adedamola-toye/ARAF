"use client";
/**
 * The agreed one-step screens for the parts of the request that live in the draft form. Every field here is a field
 * of the full form, with the same name, the same rules and the same save; only the layout differs. The screen does
 * not save on its own: the journey footer saves the whole draft before moving on.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { Briefcase, Building2, Check, Lock, Plus, Receipt, Store, Trash2 } from "lucide-react";
import { AmountInput, DigitsInput, SearchSelect, amountToKobo, formatNaira, groupAmount } from "@/components/inputs";
import { EMPLOYMENT_STATUSES, SALARY_FREQUENCIES } from "@/lib/customer-types";
import { previewMonthly, tenorChoices } from "@/lib/journey/repayment";
import s from "./screens.module.css";

type Obl = { lender: string; facilityType: string; monthly: string; outstanding: string };
type Rep = { bankName: string; accountNumber: string; accountName: string; branch: string; townCity: string };
type Dir = { id: string | null; fullName: string; bvn: string; masked: string };

export interface StatementView {
  state: "READY" | "READING" | "NOT_STARTED" | "NO_STATEMENT" | "UNAVAILABLE" | "NEEDS_ATTENTION";
  basis: string | null;
  incomeMonthlyKobo: number | null;
  detectedObligationsKobo: number;
  months: number;
  blocker: string | null;
}

export interface JourneyExtra {
  productName: string;
  applicantType: "INDIVIDUAL" | "ENTERPRISE" | "LIMITED";
  salaryProfile: boolean;
  statementDsr: boolean;
  statement: StatementView | null;
  vendorUse: Record<string, number>;
  summary: { documents: string; documentsOk: boolean; proposal: string | null; proposalOk: boolean; credit: string; creditOk: boolean };
  submitLabel: string;
  dsrExceptionNote: string | null;
}

export interface FormBag {
  screen: string;
  props: {
    applicationId: string;
    isCorrection: boolean;
    structures: { code: string; label: string; rate: string; ratePercent: string | null; insurance: string; convention: string; conventionCode: string | null }[];
    limits: { maxAmountKobo: number | null; maxTenorMonths: number | null; minTenorMonths?: number | null; dsrMax: string | null; denominator: string | null; payslipMonths: number | null; equityApplies: boolean | null; equityMin: string | null; assetCriteria: string | null; capApplies?: boolean; capMaxPercent?: string | null; fromAnnual?: boolean };
    assetProduct: boolean;
    maskedBvn: string | null;
    maskedTin: string | null;
    vendors: { vendorId: string; vendorName: string; vendorEmail: string | null; accounts: { id: string; label: string; status: string; bank: string; number: string }[] }[];
    rmLocations: { id: string; label: string }[];
    privacyConsents: { code: string; purpose: string }[];
    readiness: { ready: boolean; fieldErrors: Record<string, string>; blockers: string[]; preliminary: { result: string; dsr: string | null; maxPercent: string | null; checks: { rule: string; pass: boolean; detail: string }[]; monthly: string | null } | null };
  };
  t: Record<string, string>;
  setT: (v: Record<string, string>) => void;
  money: Record<string, string>;
  setMoney: (v: Record<string, string>) => void;
  tenor: string;
  setTenor: (v: string) => void;
  years: string;
  setYears: (v: string) => void;
  structure: string;
  setStructure: (v: string) => void;
  obligations: Obl[];
  setObligations: (v: Obl[]) => void;
  salary: { month: string; amount: string }[];
  setSalary: (v: { month: string; amount: string }[]) => void;
  consents: { code: string; granted: boolean; recordedAt: string | null }[];
  setConsents: (v: { code: string; granted: boolean; recordedAt: string | null }[]) => void;
  rep: Rep;
  setRep: (v: Rep) => void;
  directors: Dir[];
  setDirectors: (v: Dir[]) => void;
  bvn: string;
  setBvn: (v: string) => void;
  tin: string;
  setTin: (v: string) => void;
  fe: (k: string) => string | undefined;
  insuranceKobo: number | null;
  insurancePct: string;
  insuranceAdvised: boolean;
  setInsuranceAdvised: (v: boolean) => void;
  stepHref: Record<string, string>;
  extra: JourneyExtra;
}

function F({ id, label, opt, error, hint, className, children }: { id: string; label: string; opt?: string; error?: string; hint?: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={`${s.fl} ${className ?? ""}`}>
      <label htmlFor={id}>
        {label}
        {opt && <em> · {opt}</em>}
      </label>
      {children}
      {error ? <span className={s.err}>{error}</span> : hint ? <span className={s.hint}>{hint}</span> : null}
    </div>
  );
}

const Head = ({ eye, q, qs, right }: { eye: string; q: string; qs?: string; right?: React.ReactNode }) => (
  <div className={s.head}>
    <div>
      <div className={s.eye}>{eye}</div>
      <h1 className={s.q}>{q}</h1>
      {qs && <p className={s.qs}>{qs}</p>}
    </div>
    {right}
  </div>
);

export function JourneyFormScreen({ f }: { f: FormBag }) {
  const { t, setT, fe } = f;
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setT({ ...t, [k]: e.target.value });
  const setM = (k: string) => (v: string) => f.setMoney({ ...f.money, [k]: v });
  const T = f.extra.applicantType;
  const who = T === "LIMITED" ? t.companyName : t.customerName;
  const typeLabel = T === "LIMITED" ? "Limited company" : T === "ENTERPRISE" ? "Enterprise" : f.extra.salaryProfile ? "Salaried" : "Individual";
  const attribution = (f.fe("daoCode") || f.fe("branchCode")) && (
    <>
      <F id="daoCode" label="Your DAO code" error={fe("daoCode")}>
        <input id="daoCode" value={t.daoCode ?? ""} onChange={set("daoCode")} aria-invalid={!!fe("daoCode")} style={{ textTransform: "uppercase" }} />
      </F>
      <F id="branchCode" label="Your branch code" error={fe("branchCode")}>
        <input id="branchCode" value={t.branchCode ?? ""} onChange={set("branchCode")} aria-invalid={!!fe("branchCode")} style={{ textTransform: "uppercase" }} />
      </F>
    </>
  );
  const repayment = (
    <div className={s.sub}>
      <p className={s.subTitle}>Repayment account</p>
      <p className={s.qs} style={{ marginTop: 0 }}>The customer&apos;s account for repayments. You can add it now or before the offer is prepared.</p>
      <div className={s.fx}>
        <F id="repaymentBankName" label="Bank" error={fe("repaymentBankName")}>
          <input id="repaymentBankName" value={f.rep.bankName} onChange={(e) => f.setRep({ ...f.rep, bankName: e.target.value })} autoComplete="off" />
        </F>
        <F id="repaymentAccountNumber" label="Account number" error={fe("repaymentAccountNumber")}>
          <input id="repaymentAccountNumber" inputMode="numeric" value={f.rep.accountNumber} onChange={(e) => f.setRep({ ...f.rep, accountNumber: e.target.value.replace(/\D/g, "").slice(0, 10) })} autoComplete="off" />
        </F>
        <F id="repaymentAccountName" label="Account name" error={fe("repaymentAccountName")}>
          <input id="repaymentAccountName" value={f.rep.accountName} onChange={(e) => f.setRep({ ...f.rep, accountName: e.target.value })} autoComplete="off" />
        </F>
        <F id="repaymentBranch" label="Branch" opt="optional">
          <input id="repaymentBranch" value={f.rep.branch} onChange={(e) => f.setRep({ ...f.rep, branch: e.target.value })} autoComplete="off" />
        </F>
        <F id="repaymentTownCity" label="Town or city" opt="optional">
          <input id="repaymentTownCity" value={f.rep.townCity} onChange={(e) => f.setRep({ ...f.rep, townCity: e.target.value })} autoComplete="off" />
        </F>
      </div>
    </div>
  );
  const location = (
    <F id="originationLocationId" label="Your location (where you're originating from)" error={fe("originationLocationId")} className={s.span2}>
      <SearchSelect id="originationLocationId" value={t.originationLocationId ?? ""} onChange={(v) => setT({ ...t, originationLocationId: v })} options={f.props.rmLocations.map((x) => ({ value: x.id, label: x.label }))} placeholder="Search locations" invalid={!!fe("originationLocationId")} />
    </F>
  );

  switch (f.screen) {
    case "customer":
      return (
        <>
          <Head eye={`${typeLabel} · ${f.extra.productName}`} q={T === "LIMITED" ? "Who is the company?" : T === "ENTERPRISE" ? "Who is the proprietor?" : "Who is the customer?"} />
          <div className={s.fx}>
            {T === "LIMITED" ? (
              <>
                <F id="companyName" label="Company name" error={fe("companyName")} className={s.span2}>
                  <input id="companyName" value={t.companyName} onChange={set("companyName")} aria-invalid={!!fe("companyName")} />
                </F>
                <F id="registrationNumber" label="CAC number" error={fe("registrationNumber")}>
                  <input id="registrationNumber" value={t.registrationNumber} onChange={set("registrationNumber")} placeholder="RC1234567" aria-invalid={!!fe("registrationNumber")} />
                </F>
              </>
            ) : (
              <>
                <F id="bvn" label={T === "ENTERPRISE" ? "Proprietor's BVN" : "BVN"}>
                  <DigitsInput id="bvn" kind="bvn" value={f.bvn} onChange={f.setBvn} serverError={fe("bvn")} placeholder={f.props.maskedBvn ? `Saved: ${f.props.maskedBvn}` : "11 digits"} />
                </F>
                <F id="customerName" label={T === "ENTERPRISE" ? "Proprietor's legal name" : "Full name (as on the BVN)"} error={fe("customerName")} className={s.span2}>
                  <input id="customerName" value={t.customerName} onChange={set("customerName")} aria-invalid={!!fe("customerName")} autoComplete="off" />
                </F>
              </>
            )}
            <F id="phone" label="Phone number">
              <DigitsInput id="phone" kind="tel" value={t.phone} onChange={(v) => setT({ ...t, phone: v })} serverError={fe("phone")} placeholder="0803 123 4567" />
            </F>
            <F id="email" label="Email" opt="optional" error={fe("email")}>
              <input id="email" type="email" value={t.email} onChange={set("email")} placeholder="name@example.com" />
            </F>
            {T !== "INDIVIDUAL" && (
              <F id="tin" label="TIN" opt="optional" error={fe("tin")} hint={f.props.maskedTin ? `Saved: ${f.props.maskedTin}` : undefined}>
                <input id="tin" value={f.tin} onChange={(e) => f.setTin(e.target.value)} placeholder="Tax ID" autoComplete="off" />
              </F>
            )}
            {f.extra.salaryProfile && (
              <>
                <F id="businessAddress" label="Customer address" error={fe("businessAddress")} className={s.span3}>
                  <input id="businessAddress" value={t.businessAddress} onChange={set("businessAddress")} aria-invalid={!!fe("businessAddress")} />
                </F>
                {location}
              </>
            )}
            {attribution}
          </div>
          {T === "LIMITED" && (
            <div className={s.sub}>
              <p className={s.subTitle}>Directors</p>
              {fe("directors") && <span className={s.err}>{fe("directors")}</span>}
              {f.directors.map((d, i) => (
                <div className={`${s.fx} ${s.fx2}`} key={i} style={{ marginTop: 10 }}>
                  <F id={`directors.${i}.fullName`} label={`Director ${i + 1} full name`} error={fe(`directors.${i}.fullName`)}>
                    <input id={`directors.${i}.fullName`} value={d.fullName} onChange={(e) => f.setDirectors(f.directors.map((y, j) => (j === i ? { ...y, fullName: e.target.value } : y)))} />
                  </F>
                  <F id={`directors.${i}.bvn`} label="Director's BVN">
                    <DigitsInput id={`directors.${i}.bvn`} kind="bvn" value={d.bvn} serverError={fe(`directors.${i}.bvn`)} placeholder={d.masked ? `Saved: ${d.masked}` : "11 digits"} onChange={(v) => f.setDirectors(f.directors.map((y, j) => (j === i ? { ...y, bvn: v } : y)))} />
                  </F>
                </div>
              ))}
              <div style={{ display: "flex", gap: 14, marginTop: 10 }}>
                <button type="button" className={s.textBtn} onClick={() => f.setDirectors([...f.directors, { id: null, fullName: "", bvn: "", masked: "" }])}>
                  + Add a director
                </button>
                {f.directors.length > 1 && (
                  <button type="button" className={s.textBtn} onClick={() => f.setDirectors(f.directors.slice(0, -1))}>
                    Remove the last one
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      );

    case "business":
      return (
        <>
          <Head eye={`${who || "The customer"} · ${typeLabel}`} q="Tell us about the business" />
          <div className={s.fx}>
            {T === "ENTERPRISE" && (
              <>
                <F id="businessName" label="Registered business name" error={fe("businessName")}>
                  <input id="businessName" value={t.businessName} onChange={set("businessName")} aria-invalid={!!fe("businessName")} />
                </F>
                <F id="registrationNumber" label="CAC number" error={fe("registrationNumber")}>
                  <input id="registrationNumber" value={t.registrationNumber} onChange={set("registrationNumber")} placeholder="BN 3456789" aria-invalid={!!fe("registrationNumber")} />
                </F>
              </>
            )}
            <F id="businessSector" label="Business sector" error={fe("businessSector")}>
              <input id="businessSector" value={t.businessSector} onChange={set("businessSector")} placeholder="Textiles wholesale" aria-invalid={!!fe("businessSector")} />
            </F>
            <F id="businessAddress" label="Business address" error={fe("businessAddress")} className={s.span2}>
              <input id="businessAddress" value={t.businessAddress} onChange={set("businessAddress")} aria-invalid={!!fe("businessAddress")} />
            </F>
            <F id="yearsInOperation" label="Years in operation">
              <input id="yearsInOperation" inputMode="numeric" value={f.years} onChange={(e) => f.setYears(e.target.value.replace(/\D/g, "").slice(0, 3))} />
            </F>
            {!f.extra.statementDsr && (
              <F id="statedMonthlyTurnoverKobo" label="Average monthly turnover" error={fe("statedMonthlyTurnoverKobo")} hint="From the customer's statements.">
                <AmountInput id="statedMonthlyTurnoverKobo" value={f.money.statedMonthlyTurnoverKobo ?? ""} onChange={setM("statedMonthlyTurnoverKobo")} invalid={!!fe("statedMonthlyTurnoverKobo")} />
              </F>
            )}
            {location}
          </div>
          {f.props.privacyConsents.length > 0 && (
            <div className={s.sub} style={{ display: "grid", gap: 8 }}>
              {f.props.privacyConsents.map((c) => (
                <label key={c.code} className={s.ck}>
                  <input type="checkbox" checked={!!f.consents.find((x) => x.code === c.code)?.granted} onChange={(e) => f.setConsents([...f.consents.filter((x) => x.code !== c.code), { code: c.code, granted: e.target.checked, recordedAt: null }])} />
                  <span>
                    Customer permission recorded: {c.purpose}
                    {fe(`consent_${c.code}`) && <span className={s.err}>{fe(`consent_${c.code}`)}</span>}
                  </span>
                </label>
              ))}
            </div>
          )}
          {repayment}
        </>
      );

    case "employment":
      return (
        <>
          <Head eye={`${who || "The customer"} · salaried`} q="Employment and salary" />
          <div className={s.fx}>
            <F id="employerName" label="Employer" error={fe("employerName")} className={s.span2}>
              <input id="employerName" value={t.employerName} onChange={set("employerName")} aria-invalid={!!fe("employerName")} />
            </F>
            <F id="jobTitle" label="Job title" opt="optional">
              <input id="jobTitle" value={t.jobTitle} onChange={set("jobTitle")} />
            </F>
            <F id="employmentStatus" label="Employment status" opt="optional">
              <select id="employmentStatus" value={t.employmentStatus} onChange={set("employmentStatus")}>
                <option value="">Not stated</option>
                {EMPLOYMENT_STATUSES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </F>
            <F id="salaryFrequency" label="Salary paid" opt="optional">
              <select id="salaryFrequency" value={t.salaryFrequency} onChange={set("salaryFrequency")}>
                <option value="">Not stated</option>
                {SALARY_FREQUENCIES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </F>
            <F id="employmentStartDate" label="Employed since" opt="optional">
              <input id="employmentStartDate" type="date" value={t.employmentStartDate} onChange={set("employmentStartDate")} />
            </F>
            <F id="employmentConfirmationRef" label="Employment confirmation reference" opt="optional">
              <input id="employmentConfirmationRef" value={t.employmentConfirmationRef} onChange={set("employmentConfirmationRef")} />
            </F>
            <F id="statedMonthlySalaryKobo" label="Monthly net salary" error={fe("statedMonthlySalaryKobo")} hint="ARAF checks this against the payslips and statement. Reviewers see both.">
              <AmountInput id="statedMonthlySalaryKobo" value={f.money.statedMonthlySalaryKobo ?? ""} onChange={setM("statedMonthlySalaryKobo")} invalid={!!fe("statedMonthlySalaryKobo")} />
            </F>
          </div>
          <div className={s.sub}>
            <p className={s.subTitle}>Salary history{f.props.limits.payslipMonths ? ` · at least ${f.props.limits.payslipMonths} months` : ""}</p>
            {fe("salaryHistory") && <span className={s.err}>{fe("salaryHistory")}</span>}
            {f.salary.map((m, i) => (
              <div className={s.fx} key={i} style={{ marginTop: 10, alignItems: "end" }}>
                <F id={`salaryHistory.${i}.month`} label={`Month ${i + 1}`} error={fe(`salaryHistory.${i}.month`)}>
                  <input id={`salaryHistory.${i}.month`} type="month" value={m.month} onChange={(e) => f.setSalary(f.salary.map((x, j) => (j === i ? { ...x, month: e.target.value } : x)))} />
                </F>
                <F id={`salaryHistory.${i}.amount`} label="Net salary" error={fe(`salaryHistory.${i}.amount`)}>
                  <AmountInput id={`salaryHistory.${i}.amount`} value={m.amount} onChange={(v) => f.setSalary(f.salary.map((x, j) => (j === i ? { ...x, amount: v } : x)))} />
                </F>
                <button type="button" className={s.textBtn} onClick={() => f.setSalary(f.salary.filter((_, j) => j !== i))} aria-label={`Remove month ${i + 1}`}>
                  <Trash2 size={16} aria-hidden="true" /> Remove
                </button>
              </div>
            ))}
            <button type="button" className={s.textBtn} style={{ marginTop: 10 }} onClick={() => f.setSalary([...f.salary, { month: "", amount: "" }])}>
              + Add a month
            </button>
          </div>
          {repayment}
        </>
      );

    case "amount":
      return <AmountScreen f={f} setM={setM} set={set} />;
    case "vendor":
    case "asset":
      return <VendorScreen f={f} set={set} setM={setM} />;
    case "affordability":
      return <AffordabilityScreen f={f} setM={setM} set={set} />;
    case "submit":
      return <SubmitScreen f={f} />;
    default:
      return null;
  }
}

function AmountScreen({ f, setM, set }: { f: FormBag; setM: (k: string) => (v: string) => void; set: (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void }) {
  const { t, fe } = f;
  const L = f.props.limits;
  const st = f.props.structures.find((x) => x.code === f.structure) ?? (f.props.structures.length === 1 ? f.props.structures[0] : undefined);
  const amount = amountToKobo(f.money.requestedAmountKobo ?? "");
  const deposit = amountToKobo(f.money.securityDepositKobo ?? "");
  const tenorN = Number.parseInt(f.tenor, 10) || null;
  const monthly = previewMonthly({ requestedKobo: amount, depositKobo: deposit, tenor: tenorN, ratePercent: st?.ratePercent ?? null, rateConvention: st?.conventionCode ?? null });
  const choices = tenorChoices(L.minTenorMonths ?? null, L.maxTenorMonths);
  const [other, setOther] = useState(!!f.tenor && !choices.includes(Number(f.tenor)));
  return (
    <>
      <Head eye={`${f.extra.productName}${L.maxAmountKobo ? ` · up to ${formatNaira(L.maxAmountKobo)}` : ""}`} q="How much, and for how long?" />
      <div className={`${s.fx} ${s.fx1}`}>
        <F id="requestedAmountKobo" label="Amount" className={s.big} error={fe("requestedAmountKobo") ?? (amount !== null && L.maxAmountKobo !== null && amount > L.maxAmountKobo ? `The maximum for this product is ${formatNaira(L.maxAmountKobo)}.` : undefined)}>
          <AmountInput id="requestedAmountKobo" value={f.money.requestedAmountKobo ?? ""} onChange={setM("requestedAmountKobo")} invalid={!!fe("requestedAmountKobo")} max={L.maxAmountKobo} />
        </F>
        <div className={s.fl}>
          <label id="tenor-l">Tenor</label>
          <div className={s.chips} role="radiogroup" aria-labelledby="tenor-l">
            {choices.map((m) => (
              <button key={m} type="button" role="radio" aria-checked={!other && f.tenor === String(m)} className={`${s.chip} ${!other && f.tenor === String(m) ? s.chipOn : ""}`} onClick={() => { setOther(false); f.setTenor(String(m)); }}>
                {m} {Number(m) === 1 ? "month" : "months"}
              </button>
            ))}
            <button type="button" role="radio" aria-checked={other} className={`${s.chip} ${other ? s.chipOn : ""}`} onClick={() => setOther(true)}>
              Other
            </button>
            {other && <input aria-label="Tenor in months" inputMode="numeric" value={f.tenor} onChange={(e) => f.setTenor(e.target.value.replace(/\D/g, "").slice(0, 3))} style={{ width: 110 }} />}
          </div>
          {fe("tenorMonths") && <span className={s.err}>{fe("tenorMonths")}</span>}
        </div>
      </div>
      {f.props.structures.length > 1 && (
        <div className={s.sub}>
          <p className={s.subTitle}>Financing structure</p>
          {fe("structure") && <span className={s.err}>{fe("structure")}</span>}
          <div className={s.opts}>
            {f.props.structures.map((x) => (
              <button type="button" key={x.code} className={`${s.opt} ${f.structure === x.code ? s.optOn : ""}`} onClick={() => f.setStructure(x.code)} aria-pressed={f.structure === x.code} style={{ minHeight: 0 }}>
                <b>
                  {x.label} · {x.rate}
                </b>
                <span>{x.insurance}</span>
                <span className={s.tg}>{x.convention}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className={s.tiles}>
        <div className={`${s.tile} ${s.tb}`}>
          <div className={s.k}>Monthly repayment · calculated</div>
          <div className={s.v}>{monthly !== null ? formatNaira(Math.round(monthly)) : "—"}</div>
        </div>
        <div className={`${s.tile} ${s.neutral}`}>
          <div className={s.k} style={{ color: "#7c7e86" }}>Customer pays in total</div>
          <div className={s.v}>{monthly !== null && tenorN ? formatNaira(Math.round(monthly * tenorN)) : "—"}</div>
        </div>
        <div className={`${s.tile} ${s.ts}`}>
          <div className={s.k}>Takaful to fund{f.insurancePct ? ` · ${f.insurancePct}%` : ""}</div>
          <div className={s.v}>{f.insuranceKobo !== null ? formatNaira(f.insuranceKobo) : "—"}</div>
        </div>
      </div>
      <div className={`${s.fx} ${s.fx2}`} style={{ gridTemplateColumns: "2fr 1fr" }}>
        <F id="purpose" label="What is it for?" error={fe("purpose")}>
          <input id="purpose" value={t.purpose} onChange={set("purpose")} aria-invalid={!!fe("purpose")} />
        </F>
        <F id="securityDepositKobo" label="Security deposit" opt="optional" error={fe("securityDepositKobo")}>
          <AmountInput id="securityDepositKobo" value={f.money.securityDepositKobo ?? ""} onChange={setM("securityDepositKobo")} />
        </F>
        {!f.props.assetProduct && L.equityApplies && (
          <F id="equityContributionKobo" label={`Customer equity contribution${L.equityMin ? ` · at least ${L.equityMin}%` : ""}`} error={fe("equityContributionKobo")}>
            <AmountInput id="equityContributionKobo" value={f.money.equityContributionKobo ?? ""} onChange={setM("equityContributionKobo")} />
          </F>
        )}
      </div>
    </>
  );
}

function VendorScreen({ f, set, setM }: { f: FormBag; set: (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void; setM: (k: string) => (v: string) => void }) {
  const { t, fe } = f;
  const [q, setQ] = useState("");
  const cards = useMemo(
    () =>
      f.props.vendors
        .flatMap((v) => v.accounts.map((a) => ({ v, a })))
        .filter(({ v, a }) => !q.trim() || `${v.vendorName} ${a.bank} ${a.number}`.toLowerCase().includes(q.trim().toLowerCase()))
        .sort((x, y) => (f.extra.vendorUse[y.v.vendorId] ?? 0) - (f.extra.vendorUse[x.v.vendorId] ?? 0) || x.v.vendorName.localeCompare(y.v.vendorName))
        .slice(0, q.trim() ? 12 : 5),
    [q, f.props.vendors, f.extra.vendorUse],
  );
  const asset = f.screen === "asset";
  const amount = f.money.requestedAmountKobo ? `₦${groupAmount(f.money.requestedAmountKobo)}` : null;
  return (
    <>
      <Head
        eye={asset ? f.extra.productName : `${amount ?? "Amount not set"}${f.tenor ? ` · ${f.tenor} months` : ""}`}
        q={asset ? (f.extra.productName.toLowerCase().includes("drive") ? "The vehicle and the dealer" : "The asset and the supplier") : "Choose the vendor"}
        qs={asset ? "Pick the approved dealer, then describe the asset." : "Search, or pick a recent one."}
      />
      <input className={s.search} placeholder={asset ? "Search approved dealers" : "Search approved vendors"} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search approved vendors" />
      {(fe("vendorId") || fe("vendorAccountId")) && <span className={s.err}>{fe("vendorId") ?? fe("vendorAccountId")}</span>}
      {f.props.vendors.length === 0 && (
        <p className="small muted" role="status" style={{ margin: "14px 0 0" }}>
          No approved {asset ? "dealers" : "vendors"} are in the register yet. Request a new {asset ? "dealer" : "vendor"} below, or ask a vendor register officer to add one.
        </p>
      )}
      {f.props.vendors.length > 0 && cards.length === 0 && (
        <p className="small muted" role="status" style={{ margin: "14px 0 0" }}>
          {q.trim()
            ? `No approved ${asset ? "dealers" : "vendors"} match “${q.trim()}”.`
            : `Approved ${asset ? "dealers" : "vendors"} exist, but none has an active beneficiary account yet. Ask a vendor register officer to activate and verify an account.`}
        </p>
      )}
      <div className={s.opts} style={{ gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", marginTop: 14 }}>
        {cards.map(({ v, a }) => {
          const on = t.vendorId === v.vendorId && t.vendorAccountId === a.id;
          const uses = f.extra.vendorUse[v.vendorId] ?? 0;
          return (
            <button type="button" key={a.id} className={`${s.opt} ${on ? s.optOn : ""}`} aria-pressed={on} onClick={() => f.setT({ ...t, vendorId: v.vendorId, vendorAccountId: a.id })}>
              <div className={`${s.ti} ${s.tb}`}>
                <Store aria-hidden="true" />
              </div>
              <b>{v.vendorName}</b>
              <span>
                {a.bank} ••• {a.number.slice(-4)} · {a.status === "VERIFIED" ? "approved account" : "account awaiting verification"}
              </span>
              {uses > 0 && <span className={s.tg}>Used {uses} {uses === 1 ? "time" : "times"}</span>}
            </button>
          );
        })}
        <Link href={`${f.stepHref[f.screen] ?? `/journey/${f.props.applicationId}?step=${f.screen}`}&new=1`} className={`${s.opt} ${s.dash}`}>
          <div className={`${s.ti} ${s.tm}`}>
            <Plus aria-hidden="true" />
          </div>
          <b>{asset ? "Dealer not listed?" : "Vendor not listed?"}</b>
          <span>Request a new {asset ? "dealer" : "vendor"} for approval</span>
        </Link>
      </div>
      {asset && (
        <div className={s.fx}>
          <F id="assetDescription" label={f.extra.productName.toLowerCase().includes("drive") ? "Vehicle (make, model and year)" : "Asset or system"} error={fe("assetDescription")} hint={f.props.limits.assetCriteria ? `Eligibility: ${f.props.limits.assetCriteria}` : undefined} className={s.span2}>
            <input id="assetDescription" value={t.assetDescription} onChange={set("assetDescription")} aria-invalid={!!fe("assetDescription")} />
          </F>
          <F id="assetCostKobo" label="Cost on the invoice or quotation" error={fe("assetCostKobo")}>
            <AmountInput id="assetCostKobo" value={f.money.assetCostKobo ?? ""} onChange={setM("assetCostKobo")} invalid={!!fe("assetCostKobo")} />
          </F>
          <F id="deliveryAddress" label="Delivery or installation address" error={fe("deliveryAddress")} className={s.span2}>
            <input id="deliveryAddress" value={t.deliveryAddress} onChange={set("deliveryAddress")} aria-invalid={!!fe("deliveryAddress")} />
          </F>
          {f.props.limits.equityApplies && (
            <F id="equityContributionKobo" label={`Customer equity contribution${f.props.limits.equityMin ? ` · at least ${f.props.limits.equityMin}%` : ""}`} error={fe("equityContributionKobo")}>
              <AmountInput id="equityContributionKobo" value={f.money.equityContributionKobo ?? ""} onChange={setM("equityContributionKobo")} />
            </F>
          )}
        </div>
      )}
    </>
  );
}

function AffordabilityScreen({ f, setM, set }: { f: FormBag; setM: (k: string) => (v: string) => void; set: (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void }) {
  const pre = f.props.readiness.preliminary;
  const st = f.extra.statement;
  const max = pre?.maxPercent ?? f.props.limits.dsrMax;
  const dsr = pre?.dsr ? Number(pre.dsr) : null;
  const within = dsr !== null && max !== null ? dsr <= Number(max) : null;
  const [addIncome, setAddIncome] = useState(!!f.money.otherIncomeKobo);
  // ARAF reads the statements when the RM submits (submission-hold); until then the DSR shows as pending.
  const info = st?.state === "NOT_STARTED" || st?.state === "READING";

  const bar = dsr !== null && max ? Math.min(100, (dsr / Number(max)) * 100) : 0;
  const tile = (
    <div className={`${s.dsr} ${within === false ? s.dsrFail : ""}`}>
      <div className={s.k}>
        <Lock size={13} aria-hidden="true" /> DSR
      </div>
      <div className={s.big}>{dsr !== null ? `${dsr.toFixed(1)}%` : "—"}</div>
      <div style={{ fontWeight: 800, marginTop: 4 }}>
        {within === null ? (info ? "Worked out when you submit" : "Not worked out yet") : within ? `Within the ${max}% limit` : `Above the ${max}% limit`}
      </div>
      <div className={s.bar}>
        <i style={{ width: `${bar}%` }} />
      </div>
    </div>
  );

  if (f.extra.statementDsr) {
    const failing = pre?.checks.filter((c) => !c.pass && !c.rule.startsWith("DSR within")) ?? [];
    return (
      <>
        <Head eye="Calculated by ARAF" q="Can the customer afford it?" />
        {st && st.state !== "READY" && (
          <p className={s.blockers} style={{ background: info ? "#eaf1ff" : undefined, color: info ? "#1e3f86" : undefined }} role="status">
            {st.blocker}
            {(st.state === "NEEDS_ATTENTION" || st.state === "NO_STATEMENT") && (
              <>
                {" "}
                <Link href={f.stepHref.documents ?? "#"}>Go to documents</Link>
              </>
            )}
          </p>
        )}
        <div className={s.two}>
          {tile}
          <div className={s.kv}>
            <div>
              <span>{st?.basis ? `${st.basis} · statements` : "Income · statements"}</span>
              <b>{st?.incomeMonthlyKobo != null ? formatNaira(st.incomeMonthlyKobo) : "—"}</b>
            </div>
            <div>
              <span>Facility repayments found · statements</span>
              <b>{st?.state === "READY" ? formatNaira(st.detectedObligationsKobo) : "—"}</b>
            </div>
            <div>
              <span>Existing facilities · credit check (BVN)</span>
              <b style={{ color: "#7c7e86" }}>when available</b>
            </div>
            <div>
              <span>This facility</span>
              <b>{pre?.monthly ?? "—"}</b>
            </div>
          </div>
        </div>
        {failing.length > 0 && (
          <div className={s.blockers}>
            <ul>
              {failing.map((c) => (
                <li key={c.rule}>
                  {c.rule}: {c.detail}
                </li>
              ))}
            </ul>
          </div>
        )}
        {f.extra.dsrExceptionNote && within === false && <p className={s.qs}>{f.extra.dsrExceptionNote}</p>}
        <div className={`${s.ck} ${s.ckDash}`} style={{ marginTop: 14 }}>
          <span className={`${s.badge} ${s.bAmber}`}>
            <Plus aria-hidden="true" />
          </span>
          {addIncome ? (
            <div className={s.fl} style={{ flex: 1 }}>
              <label htmlFor="otherIncomeKobo">Other verified monthly income, declared by you (keep the evidence on file)</label>
              <AmountInput id="otherIncomeKobo" value={f.money.otherIncomeKobo ?? ""} onChange={setM("otherIncomeKobo")} invalid={!!f.fe("otherIncomeKobo")} />
            </div>
          ) : (
            <>
              <span>
                Other verified income not in the statements? Add it with its evidence. Reviewers see it marked <strong>declared by the RM</strong>.
              </span>
              <button type="button" className={s.textBtn} style={{ marginLeft: "auto" }} onClick={() => setAddIncome(true)}>
                + Add income
              </button>
            </>
          )}
        </div>
      </>
    );
  }

  // ARAF-calculated affordability is switched off: the RM enters the figures, exactly as in the full form.
  const L = f.props.limits;
  const total = f.obligations.reduce((n, o) => n + (amountToKobo(o.monthly) ?? 0), 0);
  return (
    <>
      <Head eye={`DSR limit ${max ?? "not configured"}%`} q="Can the customer afford it?" qs={`DSR = (existing monthly obligations + this repayment) ÷ ${L.denominator ?? "the income basis"}.`} />
      <div className={s.two}>
        {tile}
        <div className={s.kv}>
          <div>
            <span>Existing obligations</span>
            <b>{formatNaira(total)}</b>
          </div>
          <div>
            <span>This facility</span>
            <b>{pre?.monthly ?? "—"}</b>
          </div>
        </div>
      </div>
      <div className={s.fx}>
        {L.fromAnnual ? (
          <F id="annualInflowKobo" label="Verified annual inflow" error={f.fe("annualInflowKobo")}>
            <AmountInput id="annualInflowKobo" value={f.money.annualInflowKobo ?? ""} onChange={setM("annualInflowKobo")} invalid={!!f.fe("annualInflowKobo")} />
          </F>
        ) : (
          <F id="incomeBasisKobo" label={`Income basis for DSR${L.denominator ? ` (${L.denominator})` : ""}`} error={f.fe("incomeBasisKobo")}>
            <AmountInput id="incomeBasisKobo" value={f.money.incomeBasisKobo ?? ""} onChange={setM("incomeBasisKobo")} invalid={!!f.fe("incomeBasisKobo")} />
          </F>
        )}
        <F id="otherIncomeKobo" label="Other verified monthly income" opt="optional" error={f.fe("otherIncomeKobo")}>
          <AmountInput id="otherIncomeKobo" value={f.money.otherIncomeKobo ?? ""} onChange={setM("otherIncomeKobo")} />
        </F>
        <F id="proposedMonthlyObligationKobo" label="Proposed monthly repayment" opt="estimate">
          <AmountInput id="proposedMonthlyObligationKobo" value={f.money.proposedMonthlyObligationKobo ?? ""} onChange={setM("proposedMonthlyObligationKobo")} />
        </F>
        <F id="incomeBasisNote" label="How the income basis was worked out" className={s.span2}>
          <input id="incomeBasisNote" value={f.t.incomeBasisNote} onChange={set("incomeBasisNote")} />
        </F>
        {L.capApplies && (
          <F id="turnoverForCapKobo" label="Turnover for the principal cap" error={f.fe("turnoverForCapKobo")}>
            <AmountInput id="turnoverForCapKobo" value={f.money.turnoverForCapKobo ?? ""} onChange={setM("turnoverForCapKobo")} invalid={!!f.fe("turnoverForCapKobo")} />
          </F>
        )}
      </div>
      <div className={s.sub}>
        <p className={s.subTitle}>Existing obligations</p>
        {f.obligations.map((o, i) => (
          <div className={s.fx} key={i} style={{ marginTop: 10, alignItems: "end" }}>
            <F id={`obligations.${i}.lender`} label="Lender" error={f.fe(`obligations.${i}.lender`)}>
              <input id={`obligations.${i}.lender`} value={o.lender} onChange={(e) => f.setObligations(f.obligations.map((x, j) => (j === i ? { ...x, lender: e.target.value } : x)))} />
            </F>
            <F id={`obligations.${i}.monthly`} label="Monthly repayment" error={f.fe(`obligations.${i}.monthly`)}>
              <AmountInput id={`obligations.${i}.monthly`} value={o.monthly} onChange={(v) => f.setObligations(f.obligations.map((x, j) => (j === i ? { ...x, monthly: v } : x)))} />
            </F>
            <button type="button" className={s.textBtn} onClick={() => f.setObligations(f.obligations.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className={s.textBtn} style={{ marginTop: 10 }} onClick={() => f.setObligations([...f.obligations, { lender: "", facilityType: "", monthly: "", outstanding: "" }])}>
          + Add an obligation
        </button>
      </div>
    </>
  );
}

function SubmitScreen({ f }: { f: FormBag }) {
  const r = f.props.readiness;
  const t = f.t;
  const T = f.extra.applicantType;
  const name = T === "LIMITED" ? t.companyName : t.customerName;
  const vendor = f.props.vendors.find((v) => v.vendorId === t.vendorId);
  const account = vendor?.accounts.find((a) => a.id === t.vendorAccountId);
  const amount = f.money.requestedAmountKobo ? `₦${groupAmount(f.money.requestedAmountKobo)}` : "Not entered";
  const issues = [...r.blockers, ...Object.values(r.fieldErrors)];
  const card = (href: string | undefined, tint: string, color: string, k: string, v: string, sub: string, wide = false) => (
    <Link href={href ?? "#"} className={`${s.rc} ${tint} ${wide ? s.wide : ""}`}>
      <div className={s.k} style={{ color }}>
        {k}
      </div>
      <div className={s.v}>{v}</div>
      <div className={s.s}>{sub}</div>
    </Link>
  );
  return (
    <>
      <Head eye={r.ready ? "Ready to submit" : "Nearly there"} q="One last look" qs="Tap any card to change it." />
      <div className={s.summary}>
        {card(f.stepHref.customer, s.ts, "#2459c9", "Customer", name || "Not entered", [T === "ENTERPRISE" ? t.businessName : null, f.props.maskedBvn ? `BVN ${f.props.maskedBvn}` : null].filter(Boolean).join(" · ") || "Details")}
        {card(f.stepHref.amount, s.tb, "#8a5b00", "Facility", amount, `${f.tenor ? `${f.tenor} months` : "tenor not set"}${r.preliminary?.monthly ? ` · ${r.preliminary.monthly} a month` : ""}`)}
        {card(f.stepHref["credit-check"], f.extra.summary.creditOk ? s.tm : s.tr, f.extra.summary.creditOk ? "#0f7a47" : "#b42318", "Checks", `${f.extra.summary.credit}${r.preliminary?.dsr ? ` · DSR ${Number(r.preliminary.dsr).toFixed(0)}%` : ""}`, "Credit check and ARAF")}
        {card(f.stepHref.vendor ?? f.stepHref.asset, s.tl, "#6a4dd6", f.props.assetProduct ? "Asset" : "Paid to", vendor?.vendorName ?? "Not chosen", account ? `${account.bank} ••• ${account.number.slice(-4)}` : t.assetDescription || "")}
        {card(f.stepHref.documents, f.extra.summary.documentsOk ? s.tm : s.tr, f.extra.summary.documentsOk ? "#0f7a47" : "#b42318", "Documents", f.extra.summary.documents, f.extra.summary.documentsOk ? "all required" : "some still needed")}
        {f.extra.summary.proposal !== null && card(f.stepHref.proposal, f.extra.summary.proposalOk ? s.tm : s.tr, f.extra.summary.proposalOk ? "#0f7a47" : "#b42318", "Proposal", f.extra.summary.proposal, f.extra.summary.proposalOk ? "sections complete" : "sections still to write")}
        {f.insuranceKobo !== null && (
          <label className={`${s.rc} ${s.tp} ${s.wide}`} style={{ cursor: "pointer" }}>
            <div className={s.k} style={{ color: "#c2531b" }}>
              Insurance
            </div>
            <div className={s.v}>{formatNaira(f.insuranceKobo)} to fund</div>
            <div className={s.s} style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
              <input type="checkbox" checked={f.insuranceAdvised} onChange={(e) => f.setInsuranceAdvised(e.target.checked)} />
              I have told the customer to fund their AltBank account before approval. They do not pay anyone else.
            </div>
          </label>
        )}
      </div>
      {f.props.isCorrection && (
        <div className={`${s.fx} ${s.fx1}`}>
          <F id="reworkNote" label="What did you change? (shown to the reviewers)">
            <textarea id="reworkNote" name="reworkNote" rows={3} />
          </F>
        </div>
      )}
      {issues.length > 0 && (
        <div className={s.blockers} role="status">
          <strong>Before you can submit ({issues.length}, as last saved):</strong>
          <ul>
            {issues.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      {r.ready && (
        <p className={s.qs} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Check size={16} aria-hidden="true" /> Everything required is in. When you submit, ARAF analyses the bank statements and writes the credit memo, then the request goes to your Team Lead.
        </p>
      )}
    </>
  );
}

export const icons = { Briefcase, Building2, Receipt, Store };
