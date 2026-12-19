/**
 * Takaful insurance instruction worked by the Insurance desk after final approval: debit 1% of the approved amount from
 * the customer's AltBank account to the Wakeel Insurance Collections Account, then transfer 0.5% to the insurance
 * partner and the remaining balance to the remainder account. ARAF does not move money (it never connects to core
 * banking): it computes the figures from the approved terms, prompts the Insurance desk, and records its confirmation.
 * The RM never processes insurance: they only tell the customer to credit the insurance amount to their AltBank account.
 * Account details and rates are Super Admin settings (insurance_settings), not code.
 */
import type { Db, Tx } from "../db";
import { approvedRetailAssessment } from "./retail";
import { formatKobo } from "../money";
import { notify } from "./notifications";
import { enqueueEmail } from "../notify/outbox";
import { config } from "../config";

export interface InsuranceSettings {
  updated_at?: Date;
  updated_by?: string | null;
  enabled: boolean;
  total_bp: number;
  partner_bp: number;
  collections_account_no: string;
  collections_account_name: string;
  partner_account_name: string;
  partner_bank: string;
  partner_account_no: string;
  remainder_account_no: string;
  narration_prefix: string;
  /** Insurance desk applies only to requests that reach offer preparation at or after this instant. */
  desk_start_at: Date;
}

export async function insuranceSettings(
  q: Db,
): Promise<InsuranceSettings | null> {
  return (
    (
      await q.query<InsuranceSettings>(
        "SELECT * FROM insurance_settings WHERE id = 1",
      )
    ).rows[0] ?? null
  );
}

/** Split in kobo: the partner share is rounded down, the remainder takes the balance, so the parts add up to the debit. */
export function insuranceSplit(
  approvedKobo: number,
  s: Pick<InsuranceSettings, "total_bp" | "partner_bp">,
) {
  const total = Math.round((approvedKobo * s.total_bp) / 10_000);
  const partner = Math.floor((approvedKobo * s.partner_bp) / 10_000);
  return {
    totalKobo: total,
    partnerKobo: Math.min(partner, total),
    remainderKobo: total - Math.min(partner, total),
  };
}

const pct = (bp: number) =>
  `${(bp / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}%`;
const isAltBank = (bank: string | null | undefined) =>
  /alternative\s*bank|altbank/i.test(bank ?? "");

export interface InsuranceInstruction {
  applicationId: string;
  ref: string;
  customer: string;
  approvedKobo: number;
  split: ReturnType<typeof insuranceSplit>;
  settings: InsuranceSettings;
  /** The customer's AltBank account (from the repayment account when it is with The Alternative Bank). */
  customerAccount: { number: string; name: string } | null;
  narration: string;
  lines: string[];
  text: string;
  confirmed: { by: string; at: Date } | null;
  /** Evidence of payment uploaded by the Insurance desk (required before confirming). */
  evidence: { id: string; filename: string; at: Date }[];
  /** The desk found no money to debit: the request is stepped down until the customer funds their account. */
  noFunds: { at: Date; by: string | null } | null;
  /** The Noor Takaful certificate, uploaded by the Insurance desk. */
  certificate: { id: string; at: Date } | null;
}

async function approvedAmountKobo(
  q: Db,
  app: {
    id: string;
    workflow: string;
    requested_amount_kobo: string | number | null;
  },
): Promise<number> {
  if (app.workflow === "RETAIL") {
    const a = await approvedRetailAssessment(q, app.id);
    const p = (a?.inputs as { principalKobo?: number } | undefined)
      ?.principalKobo;
    if (p) return Number(p);
  }
  return Number(app.requested_amount_kobo ?? 0);
}

export async function insuranceInstruction(
  q: Db,
  appId: string,
): Promise<InsuranceInstruction | null> {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return null;
  const app = (
    await q.query(
      "SELECT id, ref, workflow, customer_name, requested_amount_kobo, repayment_account FROM applications WHERE id = $1",
      [appId],
    )
  ).rows[0];
  if (!app) return null;
  const approvedKobo = await approvedAmountKobo(q, app);
  const split = insuranceSplit(approvedKobo, s);
  const ra = app.repayment_account as {
    bankName?: string;
    accountNumber?: string;
    accountName?: string;
  } | null;
  const customerAccount =
    ra?.accountNumber && isAltBank(ra.bankName)
      ? { number: ra.accountNumber, name: ra.accountName ?? app.customer_name }
      : null;
  const customer = app.customer_name ?? "the customer";
  const narration = `${s.narration_prefix} ${customer}`.trim();
  const lines = [
    `Debit ${formatKobo(split.totalKobo)} (${pct(s.total_bp)} of the approved amount of ${formatKobo(approvedKobo)}) from the customer's AltBank account${customerAccount ? ` ${customerAccount.number} (${customerAccount.name})` : " (not yet recorded on ARAF)"} and credit the funds to ${s.collections_account_no} – ${s.collections_account_name}.`,
    `From the ${s.collections_account_name} ${s.collections_account_no}, transfer ${formatKobo(split.partnerKobo)} (${pct(s.partner_bp)} of the approved amount) to the insurance partner: Account Name: ${s.partner_account_name}; Bank: ${s.partner_bank}; Account Number: ${s.partner_account_no}.`,
    `Transfer the remaining balance of ${formatKobo(split.remainderKobo)} (${pct(s.total_bp - s.partner_bp)} of the approved amount) to account ${s.remainder_account_no} (Mandatory).`,
  ];
  const text = [
    ...lines.map((l, i) => `${i + 1}. ${l}`),
    "",
    "We would appreciate your prompt assistance and confirmation once the transactions have been completed.",
    `Narration: ${narration}`,
  ].join("\n");
  const c =
    (
      await q.query<{ by: string; at: Date }>(
        "SELECT s.full_name AS by, c.confirmed_at AS at FROM closing_confirmations c JOIN staff s ON s.id = c.confirmed_by WHERE c.application_id = $1 AND c.code = 'INSURANCE_TRANSACTIONS'",
        [appId],
      )
    ).rows[0] ?? null;
  const evidence = (
    await q.query<{ id: string; filename: string; at: Date }>(
      "SELECT id, filename, uploaded_at AS at FROM documents WHERE application_id = $1 AND category = 'INSURANCE_PAYMENT_EVIDENCE' AND superseded_at IS NULL AND scan_status <> 'REJECTED' AND purged_at IS NULL ORDER BY uploaded_at",
      [appId],
    )
  ).rows;
  const nf = (
    await q.query<{ at: Date | null; by: string | null }>(
      "SELECT a.insurance_no_funds_at AS at, s.full_name AS by FROM applications a LEFT JOIN staff s ON s.id = a.insurance_no_funds_by WHERE a.id = $1",
      [appId],
    )
  ).rows[0];
  const noFunds = nf?.at ? { at: nf.at, by: nf.by } : null;
  const certificate =
    (
      await q.query<{ id: string; at: Date }>(
        "SELECT id, uploaded_at AS at FROM documents WHERE application_id = $1 AND category = 'INSURANCE_SIGNED' AND superseded_at IS NULL AND scan_status <> 'REJECTED' AND purged_at IS NULL ORDER BY uploaded_at DESC LIMIT 1",
        [appId],
      )
    ).rows[0] ?? null;
  return {
    applicationId: appId,
    ref: app.ref,
    customer,
    approvedKobo,
    split,
    settings: s,
    customerAccount,
    narration,
    lines,
    text,
    confirmed: c,
    evidence,
    noFunds,
    certificate,
  };
}

/** Stages that end a request without disbursement: nothing is left for the Insurance desk. */
const STOPPED = ["REJECTED", "WITHDRAWN", "EXPIRED"];

/** First time the request reached the insurance stage (offer preparation). */
export async function insuranceStageEnteredAt(q: Db, appId: string): Promise<Date | null> {
  const r = (
    await q.query<{ at: Date | null }>(
      "SELECT min(entered_at) AS at FROM tasks WHERE application_id = $1 AND stage = 'OFFER_PREPARATION'",
      [appId],
    )
  ).rows[0];
  return r?.at ?? null;
}

/** Whether the Insurance desk handles this request: the instruction is on and it reached insurance at/after cutover. */
export async function insuranceDeskApplies(q: Db, appId: string, s?: InsuranceSettings | null): Promise<boolean> {
  const settings = s === undefined ? await insuranceSettings(q) : s;
  if (!settings?.enabled) return false;
  const entered = await insuranceStageEnteredAt(q, appId);
  return !!entered && new Date(entered).getTime() >= new Date(settings.desk_start_at).getTime();
}

/**
 * The Insurance desk started at 12am (WAT) on 15 December 2026. Only requests whose final approval came on or after
 * that moment go to the desk; requests approved earlier keep the earlier manual process (the RM uploads the payment
 * evidence and confirms the insurance at offer preparation). Nothing recorded before the start is deleted.
 */
export const INSURANCE_DESK_START = new Date("2026-12-14T23:00:00.000Z");

/** Whether this request's insurance is the Insurance desk's: the instruction is on and final approval came after the start. */
export async function handledByDesk(q: Db, appId: string): Promise<boolean> {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return false;
  const at = await insuranceStageEnteredAt(q, appId);
  return !at || new Date(at).getTime() >= new Date(s.desk_start_at).getTime();
}

/**
 * The Insurance desk: every request that has had final approval (it reached offer preparation) on or after the desk's
 * start, was not stopped, and whose Takaful insurance has not yet been confirmed. One queue for all products, oldest first.
 */
export async function insuranceDeskQueue(
  q: Db,
  opts: { done?: boolean; limit?: number } = {},
) {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return [];
  return (
    await q.query<{
      id: string;
      ref: string;
      customer_name: string | null;
      product_label: string | null;
      stage: string;
      queued_at: Date;
      rm_name: string | null;
      confirmed_at: Date | null;
      confirmed_by: string | null;
      no_funds_at: Date | null;
    }>(
      `SELECT a.id, a.ref, a.customer_name, a.product_label, a.stage, q.queued_at, i.full_name AS rm_name, c.confirmed_at, cs.full_name AS confirmed_by, a.insurance_no_funds_at AS no_funds_at
         FROM applications a
         JOIN LATERAL (SELECT min(t.entered_at) AS queued_at FROM tasks t WHERE t.application_id = a.id AND t.stage = 'OFFER_PREPARATION') q ON q.queued_at IS NOT NULL
         LEFT JOIN staff i ON i.id = a.initiator_id
         LEFT JOIN closing_confirmations c ON c.application_id = a.id AND c.code = 'INSURANCE_TRANSACTIONS'
         LEFT JOIN staff cs ON cs.id = c.confirmed_by
        WHERE a.stage <> ALL($1::text[]) AND q.queued_at >= $3::timestamptz AND ${opts.done ? "c.confirmed_at IS NOT NULL" : "c.confirmed_at IS NULL"}
        ORDER BY ${opts.done ? "c.confirmed_at DESC" : "q.queued_at ASC"}
        LIMIT $2`,
      [STOPPED, opts.limit ?? 200, s.desk_start_at],
    )
  ).rows;
}

/** One request as the Insurance desk sees it (whether waiting or already confirmed); null if it never reached the desk. */
export async function insuranceDeskEntry(q: Db, appId: string) {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return null;
  return (
    (
      await q.query<{
        id: string;
        ref: string;
        customer_name: string | null;
        product_label: string | null;
        stage: string;
        queued_at: Date;
        rm_name: string | null;
        confirmed_at: Date | null;
        confirmed_by: string | null;
        no_funds_at: Date | null;
      }>(
        `SELECT a.id, a.ref, a.customer_name, a.product_label, a.stage, q.queued_at, i.full_name AS rm_name, c.confirmed_at, cs.full_name AS confirmed_by, a.insurance_no_funds_at AS no_funds_at
           FROM applications a
           JOIN LATERAL (SELECT min(t.entered_at) AS queued_at FROM tasks t WHERE t.application_id = a.id AND t.stage = 'OFFER_PREPARATION') q ON q.queued_at IS NOT NULL
           LEFT JOIN staff i ON i.id = a.initiator_id
           LEFT JOIN closing_confirmations c ON c.application_id = a.id AND c.code = 'INSURANCE_TRANSACTIONS'
           LEFT JOIN staff cs ON cs.id = c.confirmed_by
          WHERE a.id = $1 AND q.queued_at >= $2::timestamptz`,
        [appId, s.desk_start_at],
      )
    ).rows[0] ?? null
  );
}

/** Whether the request is on the Insurance desk now (final approval given, not stopped, insurance not confirmed). */
export async function onInsuranceDesk(q: Db, appId: string): Promise<boolean> {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return false;
  const r = await q.query(
    `SELECT 1 FROM applications a WHERE a.id = $1 AND a.stage <> ALL($2::text[])
        AND EXISTS (SELECT 1 FROM tasks t WHERE t.application_id = a.id AND t.stage = 'OFFER_PREPARATION')
        AND (SELECT min(t.entered_at) FROM tasks t WHERE t.application_id = a.id AND t.stage = 'OFFER_PREPARATION') >= $3::timestamptz
        AND NOT EXISTS (SELECT 1 FROM closing_confirmations c WHERE c.application_id = a.id AND c.code = 'INSURANCE_TRANSACTIONS')`,
    [appId, STOPPED, s.desk_start_at],
  );
  return !!r.rowCount;
}

/**
 * At final approval the request drops onto the Insurance desk: every Insurance Desk Officer is told (in-app and
 * e-mail) and processes it. The RM does not process insurance: they are only reminded that the customer must have
 * the insurance amount in their AltBank account. While nobody holds the Insurance Desk Officer role, the Super Admin
 * receives the prompt and treats it.
 */
export async function promptInsurance(tx: Tx, appId: string, now: Date) {
  // Requests approved before the desk's start keep the earlier manual process: no desk prompt.
  if (!(await handledByDesk(tx, appId))) return;
  const s = await insuranceSettings(tx);
  if (!s?.enabled) return;
  // A request that reached offer preparation before the cutover stays on the old flow, even if reopened later.
  const entered = await insuranceStageEnteredAt(tx, appId);
  const cutover = new Date(s.desk_start_at).getTime();
  if ((entered ? Math.min(new Date(entered).getTime(), now.getTime()) : now.getTime()) < cutover) return;
  const app = (
    await tx.query<{
      ref: string;
      initiator_id: string;
      customer_name: string | null;
    }>(
      "SELECT ref, initiator_id, customer_name FROM applications WHERE id = $1",
      [appId],
    )
  ).rows[0];
  if (!app) return;
  const ins = await insuranceInstruction(tx, appId);
  const amount = ins
    ? formatKobo(ins.split.totalKobo)
    : `${pct(s.total_bp)} of the approved amount`;
  const who = app.customer_name ?? app.ref;
  // Insurance Desk Officers treat it; until one is provisioned, the Super Admin treats it.
  const { staffed, people } = await insuranceHandlers(tx);
  const link = `/insurance-desk/${appId}`;
  const assignNote = staffed
    ? ""
    : " You are receiving this because nobody holds the Insurance Desk Officer role yet; once one is assigned (Administration → Staff), these go to them.";
  for (const o of people) {
    await notify(tx, now, {
      recipientId: o.id,
      kind: "INSURANCE_TO_CONFIRM",
      title: `Insurance desk: ${app.ref} approved`,
      body: `Final approval is in for ${who}. Process the Takaful insurance (${amount}) as shown on the Insurance desk, upload the evidence of payment and confirm.${assignNote}`,
      applicationId: appId,
      link,
      dedupeKey: `insurance-desk:${appId}:${o.id}`,
    });
  }
  if (people.length)
    await enqueueEmail(tx, now, {
      kind: "INSURANCE_TO_CONFIRM",
      dedupeKey: `insurance-desk:${appId}`,
      applicationId: appId,
      to: people.map((o) => o.email),
      subject: `Insurance desk: Takaful insurance to process for ${app.ref}`,
      text: [
        `Final approval has been given for ${who} (${app.ref}).`,
        `Please process the ${pct(s.total_bp)} Takaful insurance debit (${amount}) and the two transfers. The exact amounts, accounts and narration are on the Insurance desk in ARAF:`,
        `${config.appUrl}${link}`,
        ...(ins ? ["", "Instruction to copy:", ins.text] : []),
        "",
        "Once the transactions are completed, upload the evidence of payment and confirm on ARAF. The offer pack cannot go forward until the insurance is confirmed.",
        ...(staffed
          ? []
          : [
              "",
              "You are receiving this as Super Admin because nobody holds the Insurance Desk Officer role yet. Once one is assigned, the Insurance desk receives these instead.",
            ]),
      ].join("\n"),
    });
  // The RM does not process insurance: only a reminder that the money must be in the customer's AltBank account.
  await notify(tx, now, {
    recipientId: app.initiator_id,
    kind: "INSURANCE_CUSTOMER_FUNDING",
    title: `${app.ref}: make sure the customer has funded their account`,
    body: `Do not process the insurance yourself: the Insurance desk does it. To keep ${who} moving, make sure the customer has credited ${amount} into their Alternative Bank account.`,
    applicationId: appId,
    link: `/requests/${appId}#insurance`,
    dedupeKey: `insurance-customer-funding:${appId}`,
  });
}

/** Super Admin changes the insurance instruction settings. Reason required; audited with the previous values. */
export async function saveInsuranceSettings(
  ctx: import("../context").Ctx,
  p: {
    enabled: boolean;
    totalPercent: string;
    partnerPercent: string;
    collectionsAccountNo: string;
    collectionsAccountName: string;
    partnerAccountName: string;
    partnerBank: string;
    partnerAccountNo: string;
    remainderAccountNo: string;
    narrationPrefix: string;
    reason: string;
  },
) {
  const { withTx } = await import("../db");
  const { audit } = await import("../audit");
  const { forbidden, invalid } = await import("../errors");
  const { holdsRole } = await import("./access");
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  const f: Record<string, string> = {};
  const bp = (v: string, k: string) => {
    const n = Number(v.trim());
    if (!/^\d+(\.\d{1,2})?$/.test(v.trim()) || n < 0 || n > 100) {
      f[k] = "Enter a percentage between 0 and 100 (up to two decimals).";
      return 0;
    }
    return Math.round(n * 100);
  };
  const total = bp(p.totalPercent, "totalPercent");
  const partner = bp(p.partnerPercent, "partnerPercent");
  if (!f.partnerPercent && !f.totalPercent && partner > total)
    f.partnerPercent =
      "The insurance partner's share cannot be more than the total debit.";
  const t = (v: string, k: string, label: string, max = 120) => {
    const x = v.trim();
    if (!x) f[k] = `Enter the ${label}.`;
    else if (x.length > max)
      f[k] = `Keep the ${label} under ${max} characters.`;
    return x;
  };
  const acct = (v: string, k: string, label: string) => {
    const x = t(v, k, label, 30).toUpperCase();
    if (x && !/^[A-Z0-9]{6,30}$/.test(x))
      f[k] = `Enter the ${label} as letters and digits only.`;
    return x;
  };
  const next = {
    enabled: p.enabled,
    total_bp: total,
    partner_bp: partner,
    collections_account_no: acct(
      p.collectionsAccountNo,
      "collectionsAccountNo",
      "collections account number",
    ),
    collections_account_name: t(
      p.collectionsAccountName,
      "collectionsAccountName",
      "collections account name",
    ),
    partner_account_name: t(
      p.partnerAccountName,
      "partnerAccountName",
      "insurance partner's account name",
    ),
    partner_bank: t(p.partnerBank, "partnerBank", "insurance partner's bank"),
    partner_account_no: acct(
      p.partnerAccountNo,
      "partnerAccountNo",
      "insurance partner's account number",
    ),
    remainder_account_no: acct(
      p.remainderAccountNo,
      "remainderAccountNo",
      "remaining-balance account number",
    ),
    narration_prefix: t(p.narrationPrefix, "narrationPrefix", "narration", 40),
  };
  if (p.reason.trim().length < 20)
    f.reason = "Give a reason of at least 20 characters.";
  if (Object.keys(f).length) throw invalid("Check the insurance settings.", f);
  await withTx(async (tx) => {
    if (!(await holdsRole(tx, actor.staffId, "SUPER_ADMIN"))) throw forbidden();
    const before = await insuranceSettings(tx);
    await tx.query(
      `UPDATE insurance_settings SET enabled = $1, total_bp = $2, partner_bp = $3, collections_account_no = $4, collections_account_name = $5,
              partner_account_name = $6, partner_bank = $7, partner_account_no = $8, remainder_account_no = $9, narration_prefix = $10,
              updated_by = $11, updated_at = $12 WHERE id = 1`,
      [
        next.enabled,
        next.total_bp,
        next.partner_bp,
        next.collections_account_no,
        next.collections_account_name,
        next.partner_account_name,
        next.partner_bank,
        next.partner_account_no,
        next.remainder_account_no,
        next.narration_prefix,
        actor.staffId,
        ctx.now,
      ],
    );
    await audit(tx, ctx, {
      action: "INSURANCE_SETTINGS_CHANGED",
      actorRole: "SUPER_ADMIN",
      reason: p.reason.trim(),
      details: { previous: before, next },
    });
  });
}

/**
 * Before submission the RM is shown the insurance amount and confirms the customer was told to fund their AltBank
 * account with it. The amount is recomputed here from the saved request and the current settings (never taken from
 * the browser) and recorded on the request's audit trail. Returns null when the insurance instruction is off.
 */
export async function insuranceFundingQuote(q: Db, applicationId: string) {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return null;
  const a = (
    await q.query<{ requested_amount_kobo: string | null }>(
      "SELECT requested_amount_kobo FROM applications WHERE id = $1",
      [applicationId],
    )
  ).rows[0];
  const requested = Number(a?.requested_amount_kobo ?? 0);
  if (!requested) return null;
  return {
    requestedKobo: requested,
    totalBp: s.total_bp,
    insuranceKobo: insuranceSplit(requested, s).totalKobo,
  };
}

export async function recordInsuranceFundingAdvice(
  ctx: import("../context").Ctx,
  applicationId: string,
  quote: NonNullable<Awaited<ReturnType<typeof insuranceFundingQuote>>>,
) {
  const { withTx } = await import("../db");
  const { audit } = await import("../audit");
  await withTx(async (tx) => {
    await audit(tx, ctx, {
      action: "INSURANCE_FUNDING_ADVISED",
      applicationId,
      reason: `Customer told to credit their AltBank account with ${formatKobo(quote.insuranceKobo)} (${pct(quote.totalBp)} of ${formatKobo(quote.requestedKobo)} requested) for Takaful insurance.`,
      details: {
        insuranceKobo: quote.insuranceKobo,
        requestedKobo: quote.requestedKobo,
        rateBp: quote.totalBp,
      },
    });
  });
}

// ------------------------------------------------------------------ the customer's funds

const NO_FUNDS_REASON =
  "Insurance: no money in the customer's AltBank account to debit the Takaful insurance. Stepped down until the customer funds it.";

/** From the start of a request: the originator confirms they told the customer to fund their AltBank account (audited). */
export async function confirmCustomerFundingAdvice(
  ctx: import("../context").Ctx,
  applicationId: string,
) {
  const actor = ctx.actor;
  const { withTx } = await import("../db");
  const { audit } = await import("../audit");
  const { forbidden, invalid } = await import("../errors");
  if (!actor) throw forbidden();
  await withTx(async (tx) => {
    const s = await insuranceSettings(tx);
    if (!s?.enabled)
      throw invalid("The insurance instruction is switched off.");
    const app = (
      await tx.query<{
        initiator_id: string;
        stage: string;
        requested_amount_kobo: string | null;
      }>(
        "SELECT initiator_id, stage, requested_amount_kobo FROM applications WHERE id = $1 FOR UPDATE",
        [applicationId],
      )
    ).rows[0];
    if (!app || app.initiator_id !== actor.staffId)
      throw forbidden("Only the originator confirms this.");
    if (!["DRAFT", "INITIATOR_CORRECTION"].includes(app.stage))
      throw invalid(
        "This confirmation is given while the request is being prepared.",
      );
    const done = await tx.query(
      "SELECT 1 FROM audit_events WHERE application_id = $1 AND action = 'INSURANCE_FUNDING_ADVISED' LIMIT 1",
      [applicationId],
    );
    if (done.rowCount) return;
    const requested = Number(app.requested_amount_kobo ?? 0);
    const kobo = requested ? insuranceSplit(requested, s).totalKobo : null;
    await audit(tx, ctx, {
      action: "INSURANCE_FUNDING_ADVISED",
      applicationId,
      reason: kobo
        ? `Customer told to credit their AltBank account with ${formatKobo(kobo)} (${pct(s.total_bp)} of ${formatKobo(requested)} requested) for Takaful insurance.`
        : `Customer told to credit their AltBank account with ${pct(s.total_bp)} of the amount requested for Takaful insurance.`,
      details: {
        insuranceKobo: kobo,
        requestedKobo: requested || null,
        rateBp: s.total_bp,
        at: "START",
      },
    });
  });
}

/**
 * The Insurance desk found no money in the customer's AltBank account: the request is stepped down (suspended, every
 * action paused) until the customer funds it. The RM and whoever holds the request now are told.
 */
export async function recordInsuranceNoFunds(
  ctx: import("../context").Ctx,
  applicationId: string,
  note: string,
) {
  const actor = ctx.actor;
  const { withTx } = await import("../db");
  const { audit } = await import("../audit");
  const { forbidden, invalid, conflict } = await import("../errors");
  const { holdsRole } = await import("./access");
  if (!actor) throw forbidden();
  await withTx(async (tx) => {
    if (
      !(await holdsRole(tx, actor.staffId, "INSURANCE_DESK_OFFICER")) &&
      !(await holdsRole(tx, actor.staffId, "SUPER_ADMIN"))
    )
      throw forbidden("Only the Insurance desk records this.");
    const app = (
      await tx.query<{
        ref: string;
        customer_name: string | null;
        initiator_id: string;
        stage: string;
        insurance_no_funds_at: Date | null;
        suspended_at: Date | null;
      }>(
        "SELECT ref, customer_name, initiator_id, stage, insurance_no_funds_at, suspended_at FROM applications WHERE id = $1 FOR UPDATE",
        [applicationId],
      )
    ).rows[0];
    if (!app || !(await onInsuranceDesk(tx, applicationId)))
      throw invalid("This request is not waiting on the Insurance desk.");
    if (app.insurance_no_funds_at)
      throw conflict(
        "This request is already stepped down for insurance funds.",
      );
    const ins = await insuranceInstruction(tx, applicationId);
    const amount = ins
      ? formatKobo(ins.split.totalKobo)
      : "the insurance amount";
    const why = (note ?? "").trim();
    await tx.query(
      `UPDATE applications SET insurance_no_funds_at = $2, insurance_no_funds_by = $3,
              suspended_at = coalesce(suspended_at, $2), suspended_by = CASE WHEN suspended_at IS NULL THEN $3 ELSE suspended_by END,
              suspension_reason = CASE WHEN suspended_at IS NULL THEN $4 ELSE suspension_reason END,
              lock_version = lock_version + 1, updated_at = $2
        WHERE id = $1`,
      [applicationId, ctx.now, actor.staffId, NO_FUNDS_REASON],
    );
    await audit(tx, ctx, {
      action: "INSURANCE_NO_FUNDS",
      applicationId,
      stage: app.stage as never,
      reason: why || NO_FUNDS_REASON,
      details: {
        amount: ins?.split.totalKobo ?? null,
        steppedDown: !app.suspended_at,
      },
    });
    const who = app.customer_name ?? app.ref;
    const holder = (
      await tx.query<{ assignee_id: string | null }>(
        "SELECT assignee_id FROM tasks WHERE application_id = $1 AND status = 'OPEN' LIMIT 1",
        [applicationId],
      )
    ).rows[0]?.assignee_id;
    for (const r of [
      ...new Set([app.initiator_id, holder].filter((x): x is string => !!x)),
    ])
      await notify(tx, ctx.now, {
        recipientId: r,
        kind: "INSURANCE_NO_FUNDS",
        title: `${app.ref} stepped down: no money for the insurance`,
        body: `The Insurance desk found no money in ${who}'s Alternative Bank account to debit the Takaful insurance (${amount}). The request is on hold and will not be treated until the customer credits ${amount} into the account.${why ? ` Desk note: ${why}` : ""}`,
        applicationId,
        link: `/requests/${applicationId}#insurance`,
        dedupeKey: `insurance-no-funds:${applicationId}:${ctx.now.getTime()}:${r}`,
      });
    const rm = (
      await tx.query<{ email: string; full_name: string }>(
        "SELECT email, full_name FROM staff WHERE id = $1",
        [app.initiator_id],
      )
    ).rows[0];
    if (rm)
      await enqueueEmail(tx, ctx.now, {
        kind: "INSURANCE_NO_FUNDS",
        dedupeKey: `insurance-no-funds:${applicationId}:${ctx.now.getTime()}`,
        applicationId,
        to: [rm.email],
        subject: `${app.ref} stepped down: the customer has not funded the insurance`,
        text: [
          `Dear ${rm.full_name},`,
          "",
          `The Insurance desk found no money in ${who}'s Alternative Bank account to debit the Takaful insurance of ${amount}.`,
          "The request has been stepped down and will not be treated until the customer credits the account.",
          "Ask the customer to fund the account, then tell the Insurance desk on ARAF:",
          `${config.appUrl}/requests/${applicationId}#insurance`,
        ].join("\n"),
      });
  });
}

/**
 * Who treats the insurance: every active Insurance Desk Officer; while nobody holds that role, every active Super
 * Admin does (until the Super Admin provisions someone on the desk).
 */
export async function insuranceHandlers(
  q: Db,
): Promise<{
  staffed: boolean;
  people: { id: string; email: string; full_name: string }[];
}> {
  const byRole = async (role: string) =>
    (
      await q.query<{ id: string; email: string; full_name: string }>(
        "SELECT DISTINCT s.id, s.email, s.full_name FROM role_assignments ra JOIN staff s ON s.id = ra.staff_id WHERE ra.role = $1 AND ra.active AND s.status = 'ACTIVE' ORDER BY s.full_name",
        [role],
      )
    ).rows;
  const desk = await byRole("INSURANCE_DESK_OFFICER");
  return desk.length
    ? { staffed: true, people: desk }
    : { staffed: false, people: await byRole("SUPER_ADMIN") };
}

/** The RM tells the Insurance desk the customer has now funded their account (the desk then processes it). */
export async function notifyDeskCustomerFunded(
  ctx: import("../context").Ctx,
  applicationId: string,
) {
  const actor = ctx.actor;
  const { withTx } = await import("../db");
  const { audit } = await import("../audit");
  const { forbidden, invalid } = await import("../errors");
  if (!actor) throw forbidden();
  await withTx(async (tx) => {
    const app = (
      await tx.query<{
        ref: string;
        initiator_id: string;
        assigned_rm_id: string | null;
        insurance_no_funds_at: Date | null;
      }>(
        "SELECT ref, initiator_id, assigned_rm_id, insurance_no_funds_at FROM applications WHERE id = $1",
        [applicationId],
      )
    ).rows[0];
    if (
      !app ||
      (app.initiator_id !== actor.staffId &&
        app.assigned_rm_id !== actor.staffId)
    )
      throw forbidden("Only the request's RM can tell the desk.");
    if (!app.insurance_no_funds_at)
      throw invalid("This request is not stepped down for insurance funds.");
    await audit(tx, ctx, {
      action: "INSURANCE_CUSTOMER_FUNDED",
      applicationId,
      reason:
        "The RM reports that the customer has credited their AltBank account.",
    });
    const to = (await insuranceHandlers(tx)).people;
    for (const d of to)
      await notify(tx, ctx.now, {
        recipientId: d.id,
        kind: "INSURANCE_CUSTOMER_FUNDED",
        title: `${app.ref}: the customer has funded the account`,
        body: "The RM reports that the customer has credited their Alternative Bank account. Process the Takaful insurance and confirm; the request resumes automatically.",
        applicationId,
        link: `/insurance-desk/${applicationId}`,
        dedupeKey: `insurance-funded:${applicationId}:${ctx.now.getTime()}:${d.id}`,
      });
  });
}

/** Called when the desk confirms the insurance: an insurance step-down is lifted (other suspensions stay). */
export async function liftInsuranceHold(
  tx: Tx,
  ctx: import("../context").Ctx,
  applicationId: string,
) {
  const app = (
    await tx.query<{
      ref: string;
      initiator_id: string;
      stage: string;
      insurance_no_funds_at: Date | null;
      suspension_reason: string | null;
    }>(
      "SELECT ref, initiator_id, stage, insurance_no_funds_at, suspension_reason FROM applications WHERE id = $1 FOR UPDATE",
      [applicationId],
    )
  ).rows[0];
  if (!app?.insurance_no_funds_at) return false;
  const ours = app.suspension_reason === NO_FUNDS_REASON;
  await tx.query(
    `UPDATE applications SET insurance_no_funds_at = NULL, insurance_no_funds_by = NULL,
            suspended_at = CASE WHEN $2 THEN NULL ELSE suspended_at END, suspended_by = CASE WHEN $2 THEN NULL ELSE suspended_by END,
            suspension_reason = CASE WHEN $2 THEN NULL ELSE suspension_reason END, lock_version = lock_version + 1, updated_at = $3
      WHERE id = $1`,
    [applicationId, ours, ctx.now],
  );
  const { audit } = await import("../audit");
  await audit(tx, ctx, {
    action: "INSURANCE_HOLD_LIFTED",
    applicationId,
    stage: app.stage as never,
    reason:
      "Takaful insurance confirmed by the Insurance desk; the request resumes.",
    details: { resumed: ours },
  });
  for (const r of [...new Set([app.initiator_id])])
    await notify(tx, ctx.now, {
      recipientId: r,
      kind: "INSURANCE_HOLD_LIFTED",
      title: `${app.ref} resumed: insurance confirmed`,
      body: ours
        ? "The Insurance desk has debited the insurance and confirmed it. The request is moving again."
        : "The Insurance desk has confirmed the insurance. The request is still suspended for another reason.",
      applicationId,
      link: `/requests/${applicationId}`,
      dedupeKey: `insurance-hold-lifted:${applicationId}:${ctx.now.getTime()}:${r}`,
    });
  return true;
}

/** Insurance documents only the Insurance desk handles while the insurance instruction is on. */
export const DESK_INSURANCE_DOCUMENTS = [
  "INSURANCE_PAYMENT_EVIDENCE",
  "INSURANCE_SIGNED",
  "INSURANCE_EVIDENCE",
] as const;

/**
 * Whether the Insurance desk handles this request's insurance (the instruction is on) and whether it has confirmed it.
 * When the desk handles it, Credit Officer 3's and the Pre-disbursement Officer's insurance check is the desk's
 * confirmation; nobody else uploads insurance documents.
 */
export async function deskInsuranceState(
  q: Db,
  appId: string,
): Promise<{ byDesk: boolean; confirmed: { by: string; at: Date } | null }> {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return { byDesk: false, confirmed: null };
  const byDesk = await insuranceDeskApplies(q, appId, s);
  const c =
    (
      await q.query<{ by: string; at: Date }>(
        "SELECT st.full_name AS by, c.confirmed_at AS at FROM closing_confirmations c JOIN staff st ON st.id = c.confirmed_by WHERE c.application_id = $1 AND c.code = 'INSURANCE_TRANSACTIONS'",
        [appId],
      )
    ).rows[0] ?? null;
  return { byDesk, confirmed: c };
}

/**
 * What staff see for "Insurance" on a request while the Takaful instruction is on: the percentage and amount the
 * customer funds (on the approved amount once there is one, else the requested amount). Null when the instruction
 * is off, so the product configuration's own wording applies.
 */
export async function takafulLabel(q: Db, appId: string): Promise<string | null> {
  const s = await insuranceSettings(q);
  if (!s?.enabled) return null;
  const app = (
    await q.query<{ id: string; workflow: string; requested_amount_kobo: string | null }>(
      "SELECT id, workflow, requested_amount_kobo FROM applications WHERE id = $1",
      [appId],
    )
  ).rows[0];
  if (!app) return null;
  const amount = await approvedAmountKobo(q, app);
  if (!amount) return null;
  return `Takaful ${pct(s.total_bp)} · ${formatKobo(insuranceSplit(amount, s).totalKobo)}, funded by the customer`;
}
