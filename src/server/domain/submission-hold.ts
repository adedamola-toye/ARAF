/**
 * Submit analyses the statements first (ARAF calculates affordability, switch ARAF_STATEMENT_DSR).
 *
 *  1. The RM submits (or resubmits a returned request). If everything else is in order but ARAF has not yet read
 *     the current bank statements, ARAF sends them for analysis and holds the request: it stays with the RM and
 *     cannot be changed while the analysis runs.
 *  2. When the analysis finishes, ARAF writes a short credit memo that records only the analysis results.
 *  3. If the request is then ready (DSR within the limit and nothing else outstanding), ARAF completes the RM's
 *     submission and it goes to the Team Lead. If the DSR is above the limit or the statements could not be read,
 *     the hold is lifted and the request comes back to the RM with the memo and the reason.
 *
 * The RM's own submission is what moves the request; ARAF only finishes it once the figures exist.
 */
import type { Tx } from "../db";
import { db, withTx } from "../db";
import type { Ctx } from "../context";
import type { Stage } from "./stages";
import { systemCtx } from "../context";
import { audit } from "../audit";
import { gate } from "../errors";
import { notify } from "./notifications";
import { statementDsrOn } from "./statement-dsr";

export interface AnalysisHold {
  state: "ANALYSING" | "READY" | "COMPLETING";
  kind: "SUBMIT" | "RESUBMIT";
  by: string;
  at: string;
  key: string;
  taskId: string | null;
  reworkNote: string | null;
  analysisId: string | null;
}

/** Idempotency-key suffix ARAF uses when it completes a held submission (a separate request from the RM's own). */
const AFTER_ANALYSIS = ":analysed";

type HoldApp = { id: string; ref: string; workflow: string; stage: Stage; initiator_id: string; initiator_role: string; analysis_hold?: AnalysisHold | null };

/**
 * Called at submission and resubmission (retail only). Returns null when submission can go ahead now (the switch is off,
 * or ARAF is completing a held submission whose analysis is back); otherwise starts the analysis, holds the request
 * and returns the message for the RM. Anything else outstanding is reported first, so a hold only ever waits for
 * the analysis.
 */
export async function holdForAnalysis(tx: Tx, ctx: Ctx, app: HoldApp, input: { kind: "SUBMIT" | "RESUBMIT"; key: string; taskId?: string | null; reworkNote?: string | null }) {
  if (app.workflow !== "RETAIL" || !(await statementDsrOn(tx))) return null;
  // ARAF completing a held submission once its analysis is back, as the RM who submitted: go ahead, do not analyse again.
  if (app.analysis_hold?.state === "COMPLETING" && app.analysis_hold.by === ctx.actor?.staffId) {
    await tx.query("UPDATE applications SET analysis_hold = NULL WHERE id = $1", [app.id]);
    return null;
  }
  if (app.analysis_hold) throw gate("ARAF is already analysing the bank statements for this request.");
  const { retailReadiness } = await import("./retail");
  const r = await retailReadiness(tx, app.id, ctx.now);
  const st = r.statement;
  if (!st) return null;
  const { statementBlocker } = await import("./statement-dsr");
  // "READING" only waits when an analysis is genuinely in flight; a finished analysis that could not read every
  // statement is not still reading, so a changed statement set starts a fresh analysis instead of waiting forever.
  const running = st.state === "READING" ? (await tx.query<{ id: string }>("SELECT id FROM fi_analyses WHERE application_id = $1 AND status IN ('QUEUED','PROCESSING') ORDER BY version DESC LIMIT 1", [app.id])).rows[0] ?? null : null;
  // Every submission is analysed, even when these statements were analysed before. A vendor-side processing
  // failure is retried on the next submission instead of blocking the RM with the same statements.
  const retryable = st.state === "NEEDS_ATTENTION" && !!st.retryable;
  const analyse = st.state === "NOT_STARTED" || st.state === "READY" || retryable || (st.state === "READING" && !running);
  if (!analyse && !running) {
    // If the analysis previously failed or got stuck, clear any stale analysis hold so the RM can submit again smoothly without getting trapped in draft mode.
    await tx.query("UPDATE applications SET analysis_hold = NULL WHERE id = $1", [app.id]);
    return null;
  }
  // Affordability is decided by the new analysis, so an earlier result does not stop the submission here.
  const fromEarlier = new Set([...(r.preliminary?.blockedReasons ?? []), ...(r.preliminary?.checks.filter((c) => !c.pass).map((c) => c.rule) ?? [])]);
  const own = statementBlocker(st);
  const other = [...r.blockers.filter((b) => b !== own && ![...fromEarlier].some((x) => b === x || b.startsWith(`${x}:`))), ...Object.values(r.fieldErrors)];
  if (other.length) throw gate(`The application is not ready to submit: ${other.join(" ")}`);

  let analysisId: string | null = running?.id ?? null;
  if (analyse) {
    const { startAnalysisForSubmission } = await import("./statement-analysis");
    analysisId = (await startAnalysisForSubmission(tx, ctx, app.id)).id;
  }
  const hold: AnalysisHold = { state: "ANALYSING", kind: input.kind, by: ctx.actor!.staffId, at: ctx.now.toISOString(), key: input.key, taskId: input.taskId ?? null, reworkNote: input.reworkNote ?? null, analysisId };
  await tx.query("UPDATE applications SET analysis_hold = $2, updated_at = $3 WHERE id = $1", [app.id, JSON.stringify(hold), ctx.now]);
  await audit(tx, ctx, { action: "SUBMISSION_HELD_FOR_ANALYSIS", actorRole: app.initiator_role, applicationId: app.id, stage: app.stage, details: { kind: input.kind, analysisId } });
  return {
    applicationId: app.id,
    stage: app.stage,
    message: "ARAF is analysing the bank statements. The request goes to your Team Lead as soon as the credit memo is ready, or comes back to you if something needs your attention.",
  };
}

/** The analysis on a held request has finished (called inside the analysis roll-up). */
export async function analysisFinished(tx: Tx, appId: string, analysisId: string, status: string, now: Date) {
  const app = (await tx.query<HoldApp>("SELECT id, ref, workflow, stage, initiator_id, initiator_role, analysis_hold FROM applications WHERE id = $1 FOR UPDATE", [appId])).rows[0];
  const hold = app?.analysis_hold;
  if (!app || !hold || hold.state !== "ANALYSING") return;
  // The memo records this submission's analysis only (other analyses keep their Credit Risk Report).
  if (status === "COMPLETED") await (await import("./credit-memo")).saveCreditMemo(tx, appId, analysisId, now);
  const ctx = systemCtx(now);
  const back = async (reason: string) => {
    await tx.query("UPDATE applications SET analysis_hold = NULL, updated_at = $2 WHERE id = $1", [appId, now]);
    await audit(tx, ctx, { action: "SUBMISSION_RETURNED_AFTER_ANALYSIS", actorRole: "ARAF_INTELLIGENCE", applicationId: appId, reason, details: { analysisId, status } });
    await notify(tx, now, {
      recipientId: hold.by,
      kind: "STATEMENT_ANALYSIS",
      title: `Back to you after ARAF's analysis · ${app.ref}`,
      body: reason,
      applicationId: appId,
      link: `/requests/${appId}/edit`,
      dedupeKey: `hold-back:${appId}:${analysisId}`,
    });
  };
  if (status !== "COMPLETED") {
    const retryable = ["FAILED", "REQUIRES_VERIFICATION"].includes(status) ? await (await import("./statement-dsr")).retryableAnalysisFailure(tx, analysisId) : false;
    await back(
      status === "REQUIRES_VERIFICATION"
        ? retryable
          ? "ARAF could not finish reading a large bank statement this time. Submit the request again to retry (large statements are split automatically)."
          : "ARAF could not read one or more bank statements (for example a password is needed, or the file is too large or has too many pages). Replace or unlock them, then submit again."
        : status === "PARTIALLY_COMPLETED"
          ? "ARAF could read only some of the bank statements. Replace the ones it could not read, then submit again."
          : retryable
            ? "ARAF could not process the bank statements this time. Submit the request again to retry the analysis."
            : "ARAF could not read the bank statements. Check they are the customer's statements in PDF, then replace them and submit again.",
    );
    return;
  }
  const { retailReadiness } = await import("./retail");
  const r = await retailReadiness(tx, appId, now);
  if (r.ready) {
    await tx.query("UPDATE applications SET analysis_hold = $2 WHERE id = $1", [appId, JSON.stringify({ ...hold, state: "READY" })]);
    return;
  }
  const dsr = r.preliminary?.dsr?.percent;
  const max = r.preliminary?.dsr?.maxPercent ?? r.rules?.dsr.maxPercent;
  const dsrFail = r.preliminary?.checks.some((c) => c.rule.startsWith("DSR within") && !c.pass);
  await back(
    dsrFail && dsr
      ? `ARAF's credit memo shows a DSR of ${Number(dsr).toFixed(2)}%, above the ${max}% limit. Lower the amount, extend the tenor, add a security deposit or request the DSR exception, then submit again.`
      : `After ARAF's analysis, this still needs your attention: ${[...r.blockers, ...Object.values(r.fieldErrors)].join(" ")}`,
  );
}

/**
 * Release holds that have been "analysing" for minutes with no analysis running. A finished analysis that could
 * not read every statement is not still reading, and a crashed or misclassified run must not block the RM's
 * request or its uploads indefinitely: the request comes back to the RM so submitting again starts afresh.
 */
export async function releaseOrphanedHolds(now = new Date()) {
  const rows = (
    await db.query<{ id: string; ref: string; analysis_hold: AnalysisHold }>(
      `SELECT id, ref, analysis_hold FROM applications
        WHERE analysis_hold->>'state' = 'ANALYSING'
          AND updated_at < $1
          AND NOT EXISTS (SELECT 1 FROM fi_analyses f WHERE f.application_id = applications.id AND f.status IN ('QUEUED','PROCESSING'))
        ORDER BY updated_at LIMIT 20`,
      [new Date(now.getTime() - 5 * 60_000)],
    )
  ).rows;
  for (const a of rows) {
    const h = a.analysis_hold;
    await withTx(async (tx) => {
      const r = await tx.query("UPDATE applications SET analysis_hold = NULL, updated_at = $2 WHERE id = $1 AND analysis_hold->>'state' = 'ANALYSING'", [a.id, now]);
      if (!r.rowCount) return;
      const ctx = systemCtx(now);
      await audit(tx, ctx, {
        action: "SUBMISSION_HOLD_RELEASED",
        actorRole: "ARAF_INTELLIGENCE",
        applicationId: a.id,
        reason: "No statement analysis was running for the held submission.",
        details: { kind: h.kind, analysisId: h.analysisId },
      });
      await notify(tx, now, {
        recipientId: h.by,
        kind: "STATEMENT_ANALYSIS",
        title: `Back to you · ${a.ref}`,
        body: "ARAF's statement check was interrupted before it finished. Nothing was lost; submit the request again to retry it.",
        applicationId: a.id,
        link: `/requests/${a.id}`,
        dedupeKey: `hold-orphan:${a.id}:${h.key}`,
      });
    });
  }
}

/**
 * Finish the RM's held submissions whose analysis came back ready (run by the worker). Each runs as the RM who
 * submitted, in its own transaction, exactly as their submission would have; a failure brings it back to them.
 */
export async function completeHeldSubmissions(now = new Date()) {
  await releaseOrphanedHolds(now);
  const rows = (await db.query<{ id: string; ref: string; analysis_hold: AnalysisHold }>("SELECT id, ref, analysis_hold FROM applications WHERE analysis_hold->>'state' = 'READY' ORDER BY updated_at LIMIT 20")).rows;
  const { submitApplication, performTaskAction } = await import("./workflow");
  for (const a of rows) {
    const h = a.analysis_hold;
    const staff = (await db.query<{ email: string; full_name: string }>("SELECT email, full_name FROM staff WHERE id = $1", [h.by])).rows[0];
    const role = (await db.query<{ initiator_role: string }>("SELECT initiator_role FROM applications WHERE id = $1", [a.id])).rows[0]?.initiator_role ?? null;
    const ctx: Ctx = { actor: { staffId: h.by, email: staff?.email ?? "", name: staff?.full_name ?? "", sessionId: null, activeRole: role }, now, correlationId: `araf-hold-${a.id}`, ip: null, userAgent: "ARAF Intelligence (completing the RM's submission)" };
    const claimed = await db.query("UPDATE applications SET analysis_hold = jsonb_set(analysis_hold, '{state}', '\"COMPLETING\"') WHERE id = $1 AND analysis_hold->>'state' = 'READY'", [a.id]);
    if (!claimed.rowCount) continue;
    try {
      const r =
        h.kind === "RESUBMIT" && h.taskId
          ? await performTaskAction(ctx, { taskId: h.taskId, action: "RESUBMIT", idempotencyKey: `${h.key}${AFTER_ANALYSIS}`, reworkNote: h.reworkNote } as never)
          : await submitApplication(ctx, a.id, `${h.key}${AFTER_ANALYSIS}`);
      await withTx(async (tx) => {
        await audit(tx, systemCtx(now), { action: "SUBMISSION_COMPLETED_AFTER_ANALYSIS", actorRole: "ARAF_INTELLIGENCE", applicationId: a.id, details: { kind: h.kind, submittedBy: h.by } });
        await notify(tx, now, { recipientId: h.by, kind: "STATEMENT_ANALYSIS", title: `Submitted with ARAF's credit memo · ${a.ref}`, body: r.message, applicationId: a.id, link: `/requests/${a.id}`, dedupeKey: `hold-done:${a.id}:${h.key}` });
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : "The submission could not be completed.";
      await db.query("UPDATE applications SET analysis_hold = NULL WHERE id = $1 AND analysis_hold->>'state' = 'COMPLETING'", [a.id]);
      await withTx(async (tx) => {
        await audit(tx, systemCtx(now), { action: "SUBMISSION_RETURNED_AFTER_ANALYSIS", actorRole: "ARAF_INTELLIGENCE", applicationId: a.id, reason: why.slice(0, 500), details: { kind: h.kind } });
        await notify(tx, now, { recipientId: h.by, kind: "STATEMENT_ANALYSIS", title: `Back to you after ARAF's analysis · ${a.ref}`, body: why, applicationId: a.id, link: `/requests/${a.id}/edit`, dedupeKey: `hold-fail:${a.id}:${h.key}` });
      });
    }
  }
}
