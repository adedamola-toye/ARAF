/**
 * The retail request, one step per screen. Each step shows one part of the existing request form (the same
 * fields, rules and save path) or one of the existing panels. Moving between steps saves the draft first.
 * The companion's line is built only from this request's saved data and the product's rules.
 */
import { AlertTriangle } from "lucide-react";
import { db } from "@/server/db";
import { companionFor } from "@/server/domain/araf-team";
import { isEnabled } from "@/server/domain/switches";
import { formatKobo } from "@/server/money";
import { stepLine, type StepFacts } from "@/lib/araf-team/voices";
import { journeySteps, sectionErrors } from "@/lib/journey/sections";
import { JourneyShell, type ShellStep } from "@/components/journey/JourneyShell";
import { JourneyFooter } from "@/components/journey/JourneyFooter";

interface Facts {
  step: string;
  app: { id: string; ref: string; product_label: string | null; requested_amount_kobo: string | null };
  staffId: string;
  data: { customerName?: string | null; companyName?: string | null; businessName?: string | null; requestedAmountKobo?: number | null; tenorMonths?: number | null };
  readiness: {
    ready: boolean;
    fieldErrors: Record<string, string>;
    matrix: { label: string; status: string; applies: boolean }[];
    photos: { distinctAngles: number; required: number; rmPhotoPresent: boolean; rmPhotoRequired: boolean } | null;
    proposal: { required: boolean; present: boolean; missing: string[] };
    preliminary: { dsr?: { percent: string } | null } | null;
  };
  credit: { latest?: { status: string; score: string | null; outcome: string | null } | undefined }[];
  salaryProfile: boolean;
  beneficiaryRequired: boolean;
  showOrigination: boolean;
  correction: { by: string; reason: string; stage: string } | null;
  renderForm: (j: { section: string; stepHref: Record<string, string> } | null) => React.ReactNode;
  creditPanel: React.ReactNode;
  proposalCard: React.ReactNode;
  uploads: React.ReactNode;
  beneficiaryCard: React.ReactNode;
  exceptionsCard: React.ReactNode;
  intelCard: React.ReactNode;
  insuranceBanner: React.ReactNode;
}

const short = (kobo: number) => {
  const n = kobo / 100;
  if (n >= 1_000_000) return `₦${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0).replace(/\.0$/, "")}m`;
  if (n >= 1_000) return `₦${Math.round(n / 1_000)}k`;
  return `₦${n}`;
};

export async function renderJourney(f: Facts) {
  const steps = journeySteps({ salaryProfile: f.salaryProfile, beneficiaryRequired: f.beneficiaryRequired, showOrigination: f.showOrigination, proposalRequired: f.readiness.proposal.required });
  const i = Math.max(0, steps.findIndex((s) => s.id === f.step));
  const step = steps[i];
  const base = `/requests/${f.app.id}/journey`;
  const href = (id: string) => `${base}?step=${id}`;
  const stepHref: Record<string, string> = Object.fromEntries(steps.filter((s) => s.section).map((s) => [s.section!, href(s.id)]));
  if (steps.some((s) => s.id === "proposal")) stepHref.proposal = href("proposal");

  // Done or outstanding marks come from the last saved check, the same one the full form uses.
  const errs = f.readiness.fieldErrors;
  const docsShort = f.readiness.matrix.some((m) => m.applies && m.status === "MISSING") || (!!f.readiness.photos && (f.readiness.photos.distinctAngles < f.readiness.photos.required || (f.readiness.photos.rmPhotoRequired && !f.readiness.photos.rmPhotoPresent)));
  const creditDone = f.credit.length > 0 && f.credit.every((p) => p.latest?.status === "COMPLETED");
  const outstanding = (id: string, keys: readonly string[]) =>
    id === "credit-check" ? !creditDone : id === "documents" ? docsShort : id === "proposal" ? f.readiness.proposal.required && f.readiness.proposal.missing.length > 0 : id === "review" ? !f.readiness.ready : sectionErrors(errs, keys) > 0;
  const shell: ShellStep[] = steps.map((s, n) => ({
    id: s.id,
    label: s.label,
    href: href(s.id),
    state: n === i ? "current" : outstanding(s.id, s.keys) ? (n < i ? "attention" : "todo") : n < i || s.id !== "review" ? "done" : "todo",
  }));

  // The companion: only when the ARAF Team is switched on and the person has one.
  const companion = (await isEnabled(db, "ARAF_TEAM")) ? await companionFor(db, f.staffId) : null;
  const customer = f.data.companyName || f.data.customerName || null;
  const firstCredit = f.credit.find((p) => p.latest?.status === "COMPLETED")?.latest;
  const facts: StepFacts = {
    customerName: customer ?? undefined,
    docsLeft: [...f.readiness.matrix.filter((m) => m.applies && m.status === "MISSING").map((m) => m.label), ...(f.readiness.photos && f.readiness.photos.distinctAngles < f.readiness.photos.required ? ["Business photos"] : [])],
    notNeeded: f.readiness.matrix.filter((m) => !m.applies).map((m) => m.label),
    amountLabel: f.data.requestedAmountKobo ? short(Number(f.data.requestedAmountKobo)) : undefined,
    creditResult: firstCredit?.score ? { score: Number(firstCredit.score), validDays: 30, pass: firstCredit.outcome === "PASS" } : null,
    dsrReady: !!f.readiness.preliminary?.dsr,
  };
  const line = companion
    ? stepLine(companion.voice, step.voice, facts)
    : {
        customer: "Who the customer is decides every field and document ARAF asks for.",
        "credit-check": "Every request goes through the ARAF credit check. A result stays valid for 30 days.",
        work: "Employment or business details, as you verified them.",
        amount: "Amount, tenor and structure. The repayment is calculated from the product settings.",
        vendor: "Only approved vendors and their approved accounts are listed.",
        repayment: "The account repayments will come from.",
        affordability: "Income, obligations and the DSR against the product's limit.",
        documents: "Each document the product needs at this amount, and what is still missing.",
        proposal: "Your credit proposal. Reviewers rely on what you write here.",
        origination: "Where you are originating from, and any permissions this product needs.",
        submit: "A final look before it goes to your Team Lead.",
      }[step.voice];

  const chips = [f.app.product_label ?? "", customer ?? "", f.data.requestedAmountKobo ? `${short(Number(f.data.requestedAmountKobo))}${f.data.tenorMonths ? ` · ${f.data.tenorMonths} months` : ""}` : ""].filter(Boolean);
  const prev = i > 0 ? href(steps[i - 1].id) : null;
  const next = i < steps.length - 1 ? href(steps[i + 1].id) : null;
  const banner = f.correction ? (
    <div className="alert alert-warn" role="alert" style={{ marginBottom: 14 }}>
      <AlertTriangle className="icon" aria-hidden="true" />
      <span>
        <strong>Returned by {f.correction.by}</strong> at {f.correction.stage}: {f.correction.reason}
      </span>
    </div>
  ) : null;

  let body: React.ReactNode;
  if (step.kind === "CREDIT") body = f.creditPanel;
  else if (step.kind === "PROPOSAL") body = f.proposalCard;
  else if (step.kind === "DOCUMENTS")
    body = (
      <>
        {f.renderForm({ section: "documents", stepHref })}
        <div style={{ marginTop: 16 }}>{f.uploads}</div>
      </>
    );
  else
    body = (
      <>
        {step.id === "review" && f.intelCard}
        {step.id === "review" && f.insuranceBanner}
        {f.renderForm({ section: step.section!, stepHref })}
        {step.id === "vendor" && f.beneficiaryCard}
        {step.id === "affordability" && f.exceptionsCard}
      </>
    );

  return (
    <JourneyShell
      eyebrow={`${f.app.ref} · ${f.app.product_label ?? "Financing request"}`}
      chapter={`Step ${i + 1} of ${steps.length} · ${step.label}`}
      steps={shell}
      closeHref="/requests"
      classicHref={`/requests/${f.app.id}/edit?classic=1`}
      companion={companion ? { name: companion.display_name, designation: companion.designation, portrait: companion.portrait_path, avatar: companion.avatar_path } : null}
      line={line}
      chips={chips}
      banner={banner}
    >
      {body}
      <JourneyFooter
        backHref={prev}
        nextHref={next}
        note={step.id === "review" ? `Amount requested: ${f.app.requested_amount_kobo ? formatKobo(Number(f.app.requested_amount_kobo)) : "not entered"}` : "Your draft is saved each time you move."}
      />
    </JourneyShell>
  );
}
