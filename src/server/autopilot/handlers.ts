/**
 * Autopilot handlers registered in Phase 0. Later phases add assessment, terms, documents, conditions precedent
 * and transaction preparation handlers here.
 */
import { db, withTx } from "../db";
import { raiseAlert, registerHandler } from "./index";
import { audit } from "../audit";
import { recordChainCheck, verifyAuditChain } from "../audit-chain";
import { TERMINAL_STAGES } from "../domain/stages";
import { readFacilityDocuments } from "../domain/document-reader";

let registered = false;

export function registerAutopilotHandlers() {
  if (registered) return;
  registered = true;

  // After every stage change: record who now owns the facility. A facility with no owner is flagged by the
  // stall sweep after its grace period; this job records the outcome of each hand-over.
  registerHandler(
    {
      kind: "OWNER_CHECK",
      label: "Confirm the facility has an owner after a stage change",
      maxAttempts: 3,
      async run(_ctx, job) {
        if (!job.application_id) return { skipped: "no facility" };
        const a = (await db.query<{ stage: string; suspended_at: Date | null }>("SELECT stage, suspended_at FROM applications WHERE id = $1", [job.application_id])).rows[0];
        if (!a) throw new Error("Facility not found.");
        if ((TERMINAL_STAGES as readonly string[]).includes(a.stage)) return { stage: a.stage, owner: "none needed (finished)" };
        if (a.suspended_at) return { stage: a.stage, owner: "none needed (suspended)" };
        const t = (
          await db.query<{ assignee_id: string | null; assignee_role: string; email: string | null }>(
            "SELECT t.assignee_id, t.assignee_role, s.email FROM tasks t LEFT JOIN staff s ON s.id = t.assignee_id WHERE t.application_id = $1 AND t.status = 'OPEN' ORDER BY t.seq DESC LIMIT 1",
            [job.application_id],
          )
        ).rows[0];
        return { stage: a.stage, owner: t?.email ?? null, role: t?.assignee_role ?? null };
      },
    },
    [{ event: "STAGE_CHANGED" }],
  );

  // Daily: recompute the audit trail's hash chain. A break is recorded, audited and raised to Super Admins; the
  // job itself still succeeds (the check ran), so it is not retried.
  registerHandler({
    kind: "AUDIT_CHAIN_VERIFY",
    label: "Verify the audit trail's integrity (daily)",
    maxAttempts: 3,
    async run(ctx) {
      const c = await verifyAuditChain(db);
      await withTx(async (tx) => {
        await recordChainCheck(tx, ctx.now, c, null);
        await audit(tx, ctx, { action: c.ok ? "AUDIT_CHAIN_VERIFIED" : "AUDIT_CHAIN_BROKEN", outcome: c.ok ? "SUCCESS" : "FAILURE", details: { rowsChecked: c.rowsChecked, lastSeq: c.lastSeq, brokenSeq: c.brokenSeq, detail: c.detail } });
        if (!c.ok) await raiseAlert(tx, ctx.now, { kind: "AUDIT_CHAIN", applicationId: null, message: `Audit trail check failed at chain row ${c.brokenSeq}: ${c.detail}`, dedupeKey: `AUDIT_CHAIN:${c.brokenSeq}`, roles: ["SUPER_ADMIN"] });
      });
      return { ok: c.ok, rowsChecked: c.rowsChecked, brokenSeq: c.brokenSeq };
    },
  });

  // AI document reader: read the facility's documents one after the other, then check them against each other.
  // Queued by the worker sweep when a document is unread (only while the Super Admin switch is on).
  registerHandler({
    kind: "READ_DOCUMENTS",
    label: "Read the facility's documents with AI, one after the other",
    maxAttempts: 4,
    async run(ctx, job) {
      if (!job.application_id) return { skipped: "no facility" };
      return readFacilityDocuments(ctx, job.application_id);
    },
  });
}
