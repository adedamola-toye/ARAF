/**
 * Altphones approval route (Approval workflows → Altphones). The version in force when a sale is first submitted
 * is pinned on the sale; sales submitted before configurable routes keep the original route (BPM for Smile
 * Associate sales, then Product Manager, then Unit Head).
 */
import type { Db, Tx } from "../db";
import type { AltStatus } from "@/lib/altphones";
import { routeFor, type ApprovalStage } from "@/lib/approval-workflow";
import { definitionById, pinActive } from "../domain/approval-workflows";

const STATUS_OF: Partial<Record<ApprovalStage, AltStatus>> = { ALT_BPM: "UNDER_BPM_REVIEW", ALT_PM: "UNDER_PM_REVIEW", ALT_UH: "UNDER_UNIT_HEAD_REVIEW" };
const STAGE_OF_STATUS: Partial<Record<AltStatus, ApprovalStage>> = { UNDER_BPM_REVIEW: "ALT_BPM", UNDER_PM_REVIEW: "ALT_PM", UNDER_UNIT_HEAD_REVIEW: "ALT_UH" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SaleRouteInfo = Record<string, any> & { id: string; channel: string };

/** Pin the active Altphones workflow on a sale at its first submission (kept on resubmission). */
export async function pinSaleWorkflow(tx: Tx, app: SaleRouteInfo, now: Date) {
  if (app.workflow_version_id) return app.workflow_version_id;
  const w = await pinActive(tx, "ALTPHONES", now);
  await tx.query("UPDATE altphones_applications SET workflow_version_id = $2 WHERE id = $1", [app.id, w.id]);
  app.workflow_version_id = w.id;
  return w.id;
}

/** The review statuses this sale passes through, in order. */
export async function saleRoute(q: Db, app: SaleRouteInfo): Promise<AltStatus[]> {
  const def = await definitionById(q, app.workflow_version_id ?? null, "ALTPHONES");
  const r = routeFor(def, { amountKobo: Number(app.financed_kobo ?? 0), initiatorRole: app.originator_role ?? "", channel: app.channel === "SA" ? "SA" : "DO" });
  return r.stages.map((s) => STATUS_OF[s]!).filter(Boolean);
}

/** The status after `current` (APPROVED when no review stage remains). */
export async function nextSaleStatus(q: Db, app: SaleRouteInfo, current: AltStatus | null): Promise<AltStatus> {
  const route = await saleRoute(q, app);
  if (current === null) return route[0] ?? "APPROVED";
  const i = route.indexOf(current);
  if (i >= 0) return route[i + 1] ?? "APPROVED";
  // Not on the route (should not happen once pinned): continue after its position in the original order.
  const order: AltStatus[] = ["UNDER_BPM_REVIEW", "UNDER_PM_REVIEW", "UNDER_UNIT_HEAD_REVIEW"];
  return route.find((s) => order.indexOf(s) > order.indexOf(current)) ?? "APPROVED";
}

export const saleStageOf = (s: AltStatus) => STAGE_OF_STATUS[s] ?? null;
