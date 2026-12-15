/**
 * ARAF credit check on the Relationship Manager retail route. The initiator runs it before submission on the
 * applicant (individual or enterprise proprietor) or, for a limited company, on each director, using the BVN
 * already captured in the draft. Every request goes through SeedFi on ARAF; there is no offline route.
 *   Pass: submitted as normal.
 *   Fair: submitted once the RM records a justification (Proceed with Reason); reviewers see it.
 *   Fail: submitted once the RM records a reason; each reviewer must concur before it moves forward, and a reviewer
 *         who does not concur can only return or decline it (credit-exception.ts).
 * The original SeedFi result is always kept. An unavailable result can never be bypassed.
 * A check counts only for the BVN currently on the draft and for 30 days.
 */
import type { Db } from "../db";
import { db, withTx } from "../db";
import type { Ctx } from "../context";
import { audit, auditOutsideTx } from "../audit";
import { decryptField } from "../crypto";
import { DomainError, forbidden, gate, invalid, notFound } from "../errors";
import { assertCanEdit, lockApp } from "./workflow";
import { openCreditException, type FailedCheck } from "./credit-exception";
import { loadRetailState } from "./retail";
import { bvnHash, callSeedfi, isCurrentPass, SCORE_VALID_DAYS, todayIn, validatePerson, type CreditCheckRow, type PersonInput } from "../credit/seedfi";

export interface CreditPerson {
  key: string;
  label: string;
  bvnHash: string | null;
  bvnLast4: string | null;
  latest: CreditCheckRow | undefined;
  current: boolean;
  /** Fair or Fail: the RM must give a reason (Proceed with Reason) before submitting. */
  needsReason: boolean;
}

async function persons(q: Db, appId: string): Promise<{ key: string; label: string; bvnEnc: string | null; bvnLast4: string | null }[]> {
  const { app, version, data, directors } = await loadRetailState(q, appId);
  if (app.applicant_type === "LIMITED") {
    return directors.map((d: { position: number; full_name: string; bvn_enc: string; bvn_last4: string }, i: number) => ({
      key: `DIRECTOR:${d.position ?? i + 1}`,
      label: `Director: ${d.full_name}`,
      bvnEnc: d.bvn_enc,
      bvnLast4: d.bvn_last4,
    }));
  }
  return [{ key: "APPLICANT", label: data.customerName || "Applicant", bvnEnc: version?.bvn_enc ?? null, bvnLast4: version?.bvn_last4 ?? null }];
}

export async function retailCreditStatus(q: Db, appId: string, now: Date): Promise<CreditPerson[]> {
  const ps = await persons(q, appId);
  const rows = (
    await q.query<CreditCheckRow>(
      `SELECT DISTINCT ON (c.person_key) c.*, s.full_name AS requested_by_name FROM credit_checks c LEFT JOIN staff s ON s.id = c.requested_by
        WHERE c.application_id = $1 ORDER BY c.person_key, c.created_at DESC, (c.status = 'COMPLETED') DESC`,
      [appId],
    )
  ).rows;
  const latest = new Map(rows.map((r) => [r.person_key, r]));
  return ps.map((p) => {
    const h = p.bvnEnc ? bvnHash(decryptField(p.bvnEnc)) : null;
    const l = latest.get(p.key);
    const latestForBvn = l && l.bvn_hash === h ? l : undefined;
    return { key: p.key, label: p.label, bvnHash: h, bvnLast4: p.bvnLast4, latest: latestForBvn, current: isCurrentPass(latestForBvn, h, now) && latestForBvn?.outcome === "PASS", needsReason: isCurrentNonPass(latestForBvn, h, now) };
  });
}

/** A completed Fair or Fail check for the BVN now on the draft, within the validity period: needs Proceed with Reason. */
export function isCurrentNonPass(c: CreditCheckRow | undefined, bvnHashNow: string | null, now: Date) {
  if (!c || c.status !== "COMPLETED" || !bvnHashNow || c.bvn_hash !== bvnHashNow || (c.outcome !== "FAIL" && c.outcome !== "FAIR")) return false;
  return now.getTime() - new Date(c.created_at).getTime() <= SCORE_VALID_DAYS * 86400_000;
}

/** A completed low-score (Fail) check, for the BVN now on the draft, within the validity period. */
export function isCurrentFail(c: CreditCheckRow | undefined, bvnHashNow: string | null, now: Date) {
  if (!c || c.status !== "COMPLETED" || !bvnHashNow || c.bvn_hash !== bvnHashNow || c.outcome !== "FAIL") return false;
  return now.getTime() - new Date(c.created_at).getTime() <= SCORE_VALID_DAYS * 86400_000;
}

/** People whose current SeedFi result is Fair or Fail (qualifies for Proceed with Reason). */
export async function currentLowScores(q: Db, appId: string, now: Date): Promise<FailedCheck[]> {
  return (await retailCreditStatus(q, appId, now))
    .filter((p) => isCurrentNonPass(p.latest, p.bvnHash, now))
    .map((p) => ({ checkId: p.latest!.id, person: p.label, score: p.latest!.score === null ? null : Number(p.latest!.score), outcome: p.latest!.outcome as string, checkedAt: new Date(p.latest!.created_at).toISOString() }));
}

/**
 * Blockers for submission. A current Pass continues; a Fair or Fail needs the RM's recorded reason first.
 *
 * The gate applies to the first submission. A request that was already submitted (for example one returned to the
 * RM for a correction at the offer and contract pack stage) keeps the credit check result it went through with: its
 * resubmission is not blocked again by that result or by the 30-day validity. Only a person whose BVN changed in the
 * correction, and so has no completed check for the BVN now on the request, needs a new check.
 */
export async function retailCreditBlockers(q: Db, appId: string, now: Date): Promise<string[]> {
  const st = await retailCreditStatus(q, appId, now);
  const submitted = !!(await q.query<{ submitted_at: Date | null }>("SELECT submitted_at FROM applications WHERE id = $1", [appId])).rows[0]?.submitted_at;
  const justified = !!(await openCreditException(q, appId));
  const out: string[] = [];
  for (const p of st) {
    if (!p.bvnHash) continue;
    if (submitted) {
      const checked = (await q.query("SELECT 1 FROM credit_checks WHERE application_id = $1 AND person_key = $2 AND bvn_hash = $3 AND status = 'COMPLETED' LIMIT 1", [appId, p.key, p.bvnHash])).rowCount;
      if (!checked) out.push(`The BVN for ${p.label} changed. Run the ARAF credit check for the new BVN.`);
      continue;
    }
    if (p.needsReason) {
      if (justified) continue;
      out.push(
        p.latest?.outcome === "FAIR"
          ? `The credit check returned a Fair result for ${p.label}. Give your justification under Proceed with Reason to submit the request.`
          : `The credit check returned a Fail result for ${p.label}. Give your reason under Proceed with Reason to submit the request; each reviewer must concur with it before the request moves forward.`,
      );
      continue;
    }
    if (p.current) continue;
    out.push(`Run the ARAF credit check for ${p.label}.`);
  }
  return out;
}

export async function runRetailCreditCheck(ctx: Ctx, appId: string, personKey: string, p: PersonInput) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  const v = validatePerson(p, todayIn(ctx));
  if (Object.keys(v.errors).length) throw invalid("Check the details for the credit check.", v.errors);
  let bvn: string;
  let label: string;
  try {
    ({ bvn, label } = await withTx(async (tx) => {
      const app = await lockApp(tx, appId);
      if (app.workflow !== "RETAIL") throw invalid("This is not a retail application.");
      if (app.initiator_id !== actor.staffId) throw forbidden("Only the initiator runs the credit check.");
      await assertCanEdit(tx, ctx, app);
      const person = (await persons(tx, appId)).find((x) => x.key === personKey);
      if (!person) throw notFound("Choose the applicant or director to check.");
      if (!person.bvnEnc) throw gate(`Save the BVN for ${person.label} in the request first.`);
      return { bvn: decryptField(person.bvnEnc), label: person.label };
    }));
  } catch (e) {
    if (e instanceof DomainError && e.code === "FORBIDDEN") await auditOutsideTx(ctx, { action: "CREDIT_CHECK_DENIED", outcome: "DENIED", applicationId: appId, reason: e.message });
    throw e;
  }
  const r = await callSeedfi(db, { bvn, first: v.first, last: v.last, dob: v.dob, gender: v.gender, phone: v.phone });
  return withTx(async (tx) => {
    const app = await lockApp(tx, appId);
    await tx.query(
      `INSERT INTO credit_checks (application_id, person_key, person_label, bvn_hash, bvn_last4, first_name, last_name, date_of_birth, gender, seedfi_customer_id,
          status, score, overall_score, has_history, outcome, bands, details, error, requested_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
      [app.id, personKey, label, bvnHash(bvn), bvn.slice(-4), v.first, v.last, v.dob, v.gender, r.customerId, r.status, r.score, r.overallScore, r.hasHistory, r.outcome, r.bands ? JSON.stringify(r.bands) : null, JSON.stringify(r.details), r.error, actor.staffId, ctx.now],
    );
    await audit(tx, ctx, {
      action: r.status === "COMPLETED" ? "CREDIT_CHECK_COMPLETED" : "CREDIT_CHECK_UNAVAILABLE",
      actorRole: app.initiator_role,
      applicationId: app.id,
      stage: app.stage,
      details: { person: label, bvnLast4: bvn.slice(-4), outcome: r.outcome, score: r.score, overallScore: r.overallScore, error: r.error },
    });
    if (r.outcome === "FAIL" || r.outcome === "FAIR") {
      // Fair or Fail: the request stays open. The RM may Proceed with Reason; the original result is kept as returned.
      await audit(tx, ctx, { action: "CREDIT_CHECK_LOW_SCORE", actorRole: app.initiator_role, applicationId: app.id, reason: `Credit score ${r.score} for ${label} is in the ${r.outcome === "FAIR" ? "Fair" : "low-score"} band.`, details: { person: label, score: r.score } });
    }
    const message =
      r.status === "UNAVAILABLE"
        ? `Integration unavailable — not assessed. ${r.error}`
        : r.outcome === "FAIL" || r.outcome === "FAIR"
          ? r.outcome === "FAIR"
            ? `Credit score ${r.score} for ${label}: Fair. Give your justification under Proceed with Reason, then submit.`
            : `Credit score ${r.score} for ${label}: Fail. Give your reason under Proceed with Reason, then submit; each reviewer must concur with it.`
          : `Credit score ${r.score} for ${label}: Pass. You can submit your request.`;
    return { outcome: r.outcome ?? "UNAVAILABLE", message };
  });
}
