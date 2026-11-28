"use server";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { db, withTx } from "@/server/db";
import { holdsRole } from "@/server/domain/access";
import { recordChainCheck, sealAuditChain, verifyAuditChain } from "@/server/audit-chain";
import { audit } from "@/server/audit";
import { forbidden } from "@/server/errors";

/** Super Admin: seal what is waiting, then recompute the whole chain now. */
export async function verifyChainAction(_p: ActionState): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    if (!(await holdsRole(db, ctx.actor!.staffId, "SUPER_ADMIN"))) throw forbidden();
    while ((await sealAuditChain(ctx.now)) > 0);
    const c = await verifyAuditChain(db);
    await withTx(async (tx) => {
      await recordChainCheck(tx, ctx.now, c, ctx.actor!.staffId);
      await audit(tx, ctx, { action: c.ok ? "AUDIT_CHAIN_VERIFIED" : "AUDIT_CHAIN_BROKEN", actorRole: "SUPER_ADMIN", outcome: c.ok ? "SUCCESS" : "FAILURE", details: { rowsChecked: c.rowsChecked, brokenSeq: c.brokenSeq, detail: c.detail } });
    });
    return c.ok
      ? { ok: true, message: `Intact: ${c.rowsChecked.toLocaleString()} audit records checked.`, nonce: Date.now() }
      : { ok: false, error: `Integrity check failed at chain row ${c.brokenSeq}: ${c.detail}` };
  } catch (e) {
    return toActionError(e);
  }
}
