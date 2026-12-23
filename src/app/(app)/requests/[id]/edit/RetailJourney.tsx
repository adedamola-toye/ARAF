/**
 * The retail request, one step per screen, as agreed (mockups j05 to j13 for a business owner, j104 to j111 for a
 * salaried customer). Each screen shows the fields of the request form that belong to it (same names, rules and
 * save), or the credit check, the document cards or the proposal. Moving between screens saves the draft first.
 * The words on the story card are built only from this request's saved data and the product's rules.
 */
import { AlertTriangle } from "lucide-react";
import { db } from "@/server/db";
import { companionFor } from "@/server/domain/araf-team";
import { isEnabled } from "@/server/domain/switches";
import { DOC_CATEGORIES, PHOTO_CATEGORIES, PHOTO_LABELS } from "@/server/domain/documents";
import { proposalDrafts } from "@/server/domain/proposal-drafts";
import { statementBlocker } from "@/server/domain/statement-dsr";
import { stepLine, type StepFacts } from "@/lib/araf-team/voices";
import { journeySteps, type JourneyStepDef } from "@/lib/journey/sections";
import { JourneyShell, shellStyles, type ShellStep } from "@/components/journey/JourneyShell";
import { JourneyFooter, JourneySubmit } from "@/components/journey/JourneyFooter";
import { JourneyCredit, type JourneyCreditPerson } from "@/components/journey/JourneyCredit";
import { JourneyDocuments, type JourneyDoc } from "@/components/journey/JourneyDocuments";
import { photosLeft, type JourneyPhotos } from "@/lib/journey/photos";
import { JourneyProposal } from "@/components/journey/JourneyProposal";
import type { JourneyExtra } from "@/components/journey/JourneyFormScreen";
import type { Readiness } from "@/server/domain/retail";
import type { CreditPerson } from "@/server/domain/retail-credit";
import { ProceedWithReason } from "@/components/CreditException";
import { proceedWithReasonAction, retailCreditAction, saveProposalAction } from "../../retail-actions";

type ScreenProp = { id: string; stepHref: Record<string, string>; extra: JourneyExtra };

interface Facts {
  step: string;
  newVendor?: boolean;
  app: { id: string; ref: string; product_code: string | null; product_label: string | null; requested_amount_kobo: string | null; applicant_type: string };
  staffId: string;
  data: { customerName?: string | null; companyName?: string | null; businessName?: string | null; phone?: string | null; requestedAmountKobo?: number | null; tenorMonths?: number | null; vendorId?: string | null };
  readiness: Readiness;
  credit: CreditPerson[];
  salaryProfile: boolean;
  beneficiaryRequired: boolean;
  showOrigination: boolean;
  assetProduct: boolean;
  correction: { by: string; reason: string; stage: string } | null;
  proposalContent: Record<string, string>;
  canWriteProposal: boolean;
  proposalFields: { key: string; label: string; hint: string; required: boolean }[];
  documents: {
    id: string;
    filename: string;
    category: string;
    meta: { photoCategory?: string } | null;
    statement: { status: string; errorCategory: string | null; errorMessage: string | null } | null;
  }[];
  uploadable: string[];
  supportsOtherDocs: boolean;
  lowScores: { person: string; score: number | null; outcome: string }[];
  creditReason: string | null;
  directors: string[];
  savedAt: Date;
  renderForm: (j: { section: string; stepHref: Record<string, string> } | null, screen?: ScreenProp | null) => React.ReactNode;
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
const time = (d: Date) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" }).format(new Date(d));
const split = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? "", last: parts.slice(1).join(" ") };
};
const listOf = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const lowerFirst = (x: string) => (/^[A-Z][a-z]/.test(x) ? x.charAt(0).toLowerCase() + x.slice(1) : x);
const outcomeWord = (o: string | null | undefined) => (o === "PASS" ? "Pass" : o === "FAIR" ? "Fair" : "Fail");

/** The chapter each screen belongs to on the step bar (two screens can share one, as agreed). */
function chapterOf(step: JourneyStepDef, assetLabel: string) {
  if (step.id === "customer" || step.id === "business") return "Details";
  if (step.id === "asset") return assetLabel;
  return step.label;
}

export async function renderJourney(f: Facts) {
  const r = f.readiness;
  const steps = journeySteps({ salaryProfile: f.salaryProfile, assetProduct: f.assetProduct, beneficiaryRequired: f.beneficiaryRequired, proposalRequired: r.proposal.required });
  const i = Math.max(0, steps.findIndex((s) => s.id === f.step));
  const step = steps[i];
  const base = `/journey/${f.app.id}`;
  const href = (id: string) => `${base}?step=${id}`;
  const stepHref: Record<string, string> = Object.fromEntries(steps.map((s) => [s.id, href(s.id)]));
  const T = f.app.applicant_type;
  const assetLabel = f.app.product_code === "ALT_DRIVE" ? "Vehicle" : f.app.product_code === "ALT_POWER" ? "Power system" : "Asset";

  // ---- what is done and what is outstanding (from the last save, as on the full form)
  const errs = r.fieldErrors;
  const docRows = r.matrix.filter((m) => m.applies && f.uploadable.includes(m.code));
  const present = new Set(f.documents.filter((d) => d.category === "BUSINESS_PHOTO").map((d) => d.meta?.photoCategory).filter(Boolean) as string[]);
  const photos: JourneyPhotos | null = r.photos
    ? { angles: PHOTO_CATEGORIES.map((c) => ({ code: c, label: PHOTO_LABELS[c], has: present.has(c) })), required: r.photos.required, distinct: r.photos.distinctAngles, rmPhotoRequired: r.photos.rmPhotoRequired, rmPhotoPresent: r.photos.rmPhotoPresent }
    : null;
  const onFile = (status: string) => status === "RECEIVED" || status === "EXCEPTION_APPROVED";
  const filesFor = (code: string) =>
    f.documents
      .filter((d) => d.category === code)
      .map((d) => {
        const needsAttention = !!d.statement && ["FAILED", "REQUIRES_VERIFICATION"].includes(d.statement.status);
        return { id: d.id, filename: d.filename, needsAttention, error: needsAttention ? (d.statement?.errorMessage ?? d.statement?.status ?? null) : null };
      });
  const docs: JourneyDoc[] = docRows.map((m) => ({
    code: m.code,
    label: m.label,
    detail: m.note ?? m.detail,
    onFile: onFile(m.status),
    status: m.status,
    multiple: !!DOC_CATEGORIES.find((k) => k.code === m.code)?.multiple,
    files: filesFor(m.code),
  }));
  if (photos && !docs.some((d) => d.code === "BUSINESS_PHOTO") && f.uploadable.includes("BUSINESS_PHOTO"))
    docs.push({ code: "BUSINESS_PHOTO", label: "Business photos", detail: `${photos.required} angles${photos.rmPhotoRequired ? " and one of you with the business" : ""}`, onFile: photos.distinct > 0, status: photos.distinct > 0 ? "RECEIVED" : "MISSING" });
  const docsDone = docs.filter((d) => (d.code === "BUSINESS_PHOTO" && photos ? photosLeft(photos) === 0 : d.onFile)).length;
  const docsShort = docsDone < docs.length;
  const creditDone = f.credit.length > 0 && f.credit.every((p) => p.current || p.needsReason);
  const keyErrors = (keys: readonly string[]) => Object.keys(errs).some((k) => keys.some((x) => k === x || k.startsWith(`${x}.`) || (x.endsWith("_") && k.startsWith(x))));
  const outstanding = (s: JourneyStepDef) =>
    s.id === "credit-check" ? !creditDone : s.id === "documents" ? docsShort : s.id === "proposal" ? r.proposal.missing.length > 0 : s.id === "submit" ? !r.ready : s.id === "affordability" ? false : keyErrors(s.keys);

  // ---- the step bar: the start chapters (done), then one item per chapter
  const prefix = f.salaryProfile ? ["Customer", "Product"] : ["Customer", "Facility"];
  const chapters: { label: string; ids: string[] }[] = [];
  for (const s of steps) {
    const c = chapterOf(s, assetLabel);
    const last = chapters[chapters.length - 1];
    if (last && last.label === c) last.ids.push(s.id);
    else chapters.push({ label: c, ids: [s.id] });
  }
  const shell: ShellStep[] = [
    ...prefix.map((label) => ({ id: `start-${label}`, label, href: "", state: "done" as const })),
    ...chapters.map((c): ShellStep => {
      const idx = c.ids.map((id) => steps.findIndex((s) => s.id === id));
      const current = c.ids.includes(step.id);
      const open = idx.some((n) => outstanding(steps[n]));
      const before = Math.max(...idx) < i;
      return { id: c.label, label: c.label, href: href(c.ids[0]), state: current ? "current" : open ? (before ? "attention" : "todo") : before ? "done" : "todo" };
    }),
  ];
  const chapterNo = prefix.length + chapters.findIndex((c) => c.ids.includes(step.id)) + 1;
  const chapterLabel = chapterOf(step, assetLabel);

  // ---- the story card: the agreed title and line for this screen, from saved facts only
  const customer = (T === "LIMITED" ? f.data.companyName : f.data.customerName) || null;
  const first = T === "LIMITED" ? customer : f.data.customerName ? split(f.data.customerName).first : null;
  const latest = f.credit.find((p) => p.latest?.status === "COMPLETED")?.latest;
  const notNeeded = r.matrix.filter((m) => !m.applies).map((m) => lowerFirst(m.label));
  const amount = f.data.requestedAmountKobo ? short(Number(f.data.requestedAmountKobo)) : null;
  const drafts: Record<string, string> = r.proposal.required ? ((await proposalDrafts(db, f.app.id, new Date())) as Record<string, string>) : {};
  const draftable = Object.keys(drafts).filter((k) => !(f.proposalContent[k] ?? "").trim());
  const st = r.statement;
  const story: Record<string, [string, string]> = {
    customer: [T === "LIMITED" ? "Meet the company." : T === "ENTERPRISE" ? "Meet the proprietor." : "Meet the customer.", "Type it once. ARAF reuses it for the credit check, the offer and the mandate."],
    business: ["Now the business.", "Where it trades, what it does, and where you're originating from."],
    employment: [first ? `Where does ${first} work?` : "Where does the customer work?", "The salary you enter is checked by ARAF against the payslips and statements. Reviewers see both."],
    "credit-check": ["Quick credit check.", customer ? "Name, BVN and phone are already filled in from the last step. Add two details and consent." : "Add the customer's details on the first screen, then run the check here."],
    amount: [first ? `How much does ${first} need?` : "How much, over how long?", "Monthly repayment, total and Takaful are calculated as you type."],
    vendor: ["Who gets paid?", "Only approved vendors. The money goes straight to the vendor's approved account, never to the customer."],
    asset: [assetLabel === "Vehicle" ? "Which car?" : assetLabel === "Power system" ? "Which system?" : "Which asset?", `Pick the dealer and describe the ${assetLabel.toLowerCase()}. ARAF checks it against the ${f.app.product_label ?? "product"} asset rules.`],
    documents: ["The paperwork.", `One card per document. Drop a file on a card, or tap to take a photo.${notNeeded.length && amount ? ` Not needed at ${amount}: ${listOf(notNeeded)}.` : ""}`],
    affordability: ["ARAF does the maths.", "You don't enter these figures. ARAF reads them from the bank statements when you submit, and nobody can type them in."],
    proposal: [
      "Your credit story.",
      draftable.length ? `One question at a time. ARAF drafted ${draftable.length} section${draftable.length === 1 ? "" : "s"} from what you entered. Check ${draftable.length === 1 ? "it" : "them"}. The other ${f.proposalFields.length - draftable.length} are in your words.` : "One question at a time, in your words.",
    ],
    submit: [r.ready ? "Everything's in." : "Nearly there.", "Take a last look. Tap any card to change it."],
  };
  const [title, text] = story[step.id] ?? ["", ""];
  const companion = (await isEnabled(db, "ARAF_TEAM")) ? await companionFor(db, f.staffId) : null;
  const facts: StepFacts = {
    customerName: customer ?? undefined,
    docsLeft: docs.filter((d) => !d.onFile).map((d) => d.label),
    notNeeded,
    amountLabel: amount ?? undefined,
    creditResult: latest?.score ? { score: Number(latest.score), validDays: 30, pass: latest.outcome === "PASS" } : null,
    dsrReady: st?.state === "READY" && !!r.preliminary?.dsr,
  };
  // The details screens keep the agreed words; the companion speaks in their own voice on the others.
  const line = companion && step.id !== "customer" && step.id !== "business" ? stepLine(companion.voice, step.voice, facts) : text;

  // ---- the trail of what is already settled
  const vendorName = f.data.vendorId ? ((await db.query<{ name: string }>("SELECT name FROM vendors WHERE id = $1", [f.data.vendorId])).rows[0]?.name ?? null) : null;
  const dsr = r.preliminary?.dsr?.percent;
  const chips = [
    f.salaryProfile ? "Salaried" : "Business owner",
    f.app.product_label ?? "",
    T === "LIMITED" ? "Limited company" : T === "ENTERPRISE" ? "Enterprise" : "",
    T === "LIMITED" ? "" : (f.data.customerName ?? ""),
    (T === "LIMITED" ? f.data.companyName : f.data.businessName) ?? "",
    latest?.score ? `${outcomeWord(latest.outcome)} ${Number(latest.score)}` : "",
    amount ? `${amount}${f.data.tenorMonths ? ` · ${f.data.tenorMonths} months` : ""}` : "",
    vendorName ?? "",
    !docsShort && docs.length ? `${docs.length} documents` : "",
    dsr ? `DSR ${Number(dsr).toFixed(0)}%` : "",
  ].filter(Boolean);

  // ---- this screen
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
  const eye = [customer, T === "LIMITED" ? "Limited company" : T === "ENTERPRISE" ? "Enterprise" : f.salaryProfile ? "Salaried" : null].filter(Boolean).join(" · ") || (f.app.product_label ?? "");
  const saved = `Draft saved · ${time(f.savedAt)}`;

  let panel: React.ReactNode;
  if (step.kind === "PROPOSAL") {
    panel = (
      <>
        {banner && (
          <div className={shellStyles.pbody} style={{ flex: "none", paddingBottom: 0 }}>
            {banner}
          </div>
        )}
        <JourneyProposal
          applicationId={f.app.id}
          canEdit={f.canWriteProposal}
          backHref={prev}
          doneHref={next ?? href("submit")}
          action={saveProposalAction}
          questions={f.proposalFields.map((q) => ({ ...q, saved: f.proposalContent[q.key] ?? "", draft: drafts[q.key] ?? null }))}
        />
      </>
    );
  } else {
    let body: React.ReactNode;
    let footer: React.ReactNode = <JourneyFooter backHref={prev} nextHref={next} note={saved} />;
    if (step.kind === "CREDIT") {
      const persons: JourneyCreditPerson[] = f.credit.map((p) => {
        const name = p.key === "APPLICANT" ? (f.data.customerName ?? "") : p.label.replace(/^Director:\s*/, "");
        const n = split(name);
        return {
          key: p.key,
          label: p.label,
          bvnLast4: p.bvnLast4,
          firstName: p.latest?.first_name ?? n.first,
          lastName: p.latest?.last_name ?? n.last,
          phone: p.key === "APPLICANT" ? (f.data.phone ?? "") : "",
          current: p.current,
          needsReason: p.needsReason,
          result: p.latest
            ? { status: p.latest.status, score: p.latest.score === null ? null : Number(p.latest.score), outcome: p.latest.outcome ?? null, validUntil: (p.latest.details as { validUntil?: string } | null)?.validUntil ?? null, error: p.latest.error ?? null }
            : null,
        };
      });
      body = (
        <JourneyCredit applicationId={f.app.id} persons={persons} action={retailCreditAction} eye={eye}>
          {f.lowScores.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <ProceedWithReason applicationId={f.app.id} failed={f.lowScores} existingReason={f.creditReason} action={proceedWithReasonAction} />
            </div>
          )}
        </JourneyCredit>
      );
    } else if (step.kind === "DOCUMENTS") {
      body = <JourneyDocuments applicationId={f.app.id} eye={`${docs.length} for ${amount ? `${amount} ` : ""}${f.app.product_label ?? ""}`} docs={docs} photos={photos} canAddOther={f.supportsOtherDocs} />;
      footer = <JourneyFooter backHref={prev} nextHref={next} note={saved} nextDisabled={docsShort} />;
    } else {
      const vendorUse = Object.fromEntries(
        (
          await db.query<{ id: string; n: number }>(
            "SELECT v.data->>'vendorId' AS id, count(*)::int AS n FROM applications a JOIN application_versions v ON v.id = a.current_version_id WHERE a.initiator_id = $1 AND v.data->>'vendorId' IS NOT NULL GROUP BY 1",
            [f.staffId],
          )
        ).rows.map((x) => [x.id, x.n]),
      );
      const dsrFail = !!r.preliminary?.dsr && !r.preliminary.dsr.pass;
      const proposalNeeded = f.proposalFields.filter((q) => q.required);
      const proposalFilled = proposalNeeded.filter((q) => (f.proposalContent[q.key] ?? "").trim()).length;
      const extra: JourneyExtra = {
        productName: r.productName,
        applicantType: T as JourneyExtra["applicantType"],
        salaryProfile: f.salaryProfile,
        statementDsr: !!st,
        statement: st ? { state: st.state, basis: st.basis, incomeMonthlyKobo: st.incomeMonthlyKobo, detectedObligationsKobo: st.detectedObligationsKobo, months: st.months, blocker: statementBlocker(st) } : null,
        vendorUse,
        summary: {
          documents: `${docsDone} of ${docs.length}`,
          documentsOk: !docsShort,
          proposal: r.proposal.required ? `${proposalFilled} of ${proposalNeeded.length}` : null,
          proposalOk: r.proposal.missing.length === 0,
          credit: latest?.score ? `${outcomeWord(latest.outcome)} ${Number(latest.score)}` : "Not run",
          creditOk: creditDone,
        },
        submitLabel: f.correction ? "Resubmit" : "Submit for approval",
        dsrExceptionNote: dsrFail && r.rules?.dsr.exceptionAllowed ? "Above the limit: lower the amount, extend the tenor, add a security deposit or request the DSR exception below." : null,
      };
      body = (
        <>
          {step.id === "submit" && f.intelCard}
          {(step.id === "vendor" || step.id === "asset") && f.newVendor && <div id="new-vendor" style={{ marginBottom: 18 }}>{f.beneficiaryCard}</div>}
          {f.renderForm(null, { id: step.id, stepHref, extra })}
          {step.id === "affordability" && (dsrFail || r.matrix.some((m) => m.code === "AFS" && m.applies && m.status === "MISSING")) && <div style={{ marginTop: 16 }}>{f.exceptionsCard}</div>}
        </>
      );
      if (step.id === "submit")
        footer = (
          <JourneyFooter backHref={prev} nextHref={null} note={saved}>
            <JourneySubmit label={extra.submitLabel} disabled={!r.ready} />
          </JourneyFooter>
        );
    }
    panel = (
      <>
        <div className={shellStyles.pbody}>
          {banner}
          {body}
        </div>
        {footer}
      </>
    );
  }

  return (
    <JourneyShell
      chapter={`Chapter ${chapterNo} · ${chapterLabel}`}
      title={title}
      steps={shell}
      closeHref="/requests"
      companion={companion ? { name: companion.display_name, designation: companion.designation, portrait: companion.portrait_path, avatar: companion.avatar_path } : null}
      line={line}
      chips={chips}
    >
      {panel}
    </JourneyShell>
  );
}
