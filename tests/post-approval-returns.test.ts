/**
 * After final approval, anything sent back to the RM goes straight back to the officer who sent it when the RM
 * returns it: it never restarts the chain, and the screens show it at that step. Synthetic data only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { act, ctxFor, openTaskOf, confirmClosing } from "@/server/demo/scenario";
import { applyConfig, approveRetailTemplates, createRetailCase, driveBusinessReview, driveCredit, driveToDisbursementCheck, syntheticConfig, uploadRequiredPack } from "@/server/demo/retail-scenario";
import { generateClosingDocuments } from "@/server/domain/closing-docs";
import { generateOffer } from "@/server/domain/offer";
import { saveRetailDraft } from "@/server/domain/retail";
import { facilityState } from "@/server/domain/facility-timeline";
import { initiatorRequests } from "@/server/domain/views";
import { journeyStep } from "@/lib/journey";

const N = (n: number) => n * 100;
beforeEach(resetDb);

async function approved(twoLevel: boolean) {
  await db.query("UPDATE disbursement_settings SET two_level_enabled = $1", [twoLevel]);
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
  const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
  await approveRetailTemplates();
  await driveBusinessReview(id);
  await driveCredit(id);
  await generateClosingDocuments(id);
  return id;
}
const stagesSince = async (id: string, seq: number) => (await db.query("SELECT stage FROM tasks WHERE application_id = $1 AND seq > $2 ORDER BY seq", [id, seq])).rows.map((r) => r.stage);
const lastSeq = async (id: string) => Number((await db.query("SELECT max(seq) AS s FROM tasks WHERE application_id = $1", [id])).rows[0].s);

describe("returns after final approval go back to the officer who sent them", () => {
  it("Disbursement Officer 1 → RM (who changes the amount) → the same Disbursement Officer 1, nothing in between", async () => {
    const id = await approved(true);
    await driveToDisbursementCheck(id);
    const do1 = await openTaskOf(id);
    expect(do1.stage).toBe("DISBURSEMENT_CHECK");
    await act(id, "RETURN", { reason: "The invoice amount differs from the approved amount." });
    const rm = await openTaskOf(id);
    expect(rm.stage).toBe("INITIATOR_CORRECTION");
    // Shown at the disbursement step, not back at the start; the next step names where it goes.
    expect(journeyStep(rm.stage, (await initiatorRequests(db, rm.assignee_id!)).find((r: { id: string }) => r.id === id)!.returned_from)).toBe(journeyStep("DISBURSEMENT_CHECK"));
    expect((await facilityState(db, id, new Date()))!.nextAction).toMatch(/send it straight back to Disbursement check/);
    const seq = await lastSeq(id);
    await saveRetailDraft(await ctxFor(rm.email!), id, { data: { requestedAmountKobo: N(9_500_000) } as never });
    await act(id, "RESUBMIT", {});
    expect(await stagesSince(id, seq)).toEqual(["DISBURSEMENT_CHECK"]);
    expect((await openTaskOf(id)).assignee_id).toBe(do1.assignee_id);
  });

  it("Pre-disbursement Officer → RM → the same Pre-disbursement Officer", async () => {
    const id = await approved(true);
    await driveToDisbursementCheck(id, new Date(), { stopAtPdo: true });
    const pdo = await openTaskOf(id);
    expect(pdo.stage).toBe("PRE_DISBURSEMENT_REVIEW");
    await act(id, "RETURN", { reason: "The signed GSI form is missing a page." });
    expect((await openTaskOf(id)).stage).toBe("OFFER_PREPARATION");
    expect((await facilityState(db, id, new Date()))!.nextAction).toMatch(/send it straight back to/);
    const seq = await lastSeq(id);
    await act(id, "SUBMIT_PACK", { contractStepsConfirmed: true });
    expect(await stagesSince(id, seq)).toEqual(["PRE_DISBURSEMENT_REVIEW"]);
    expect((await openTaskOf(id)).assignee_id).toBe(pdo.assignee_id);
  });

  it("Credit Officer 3 → RM → the same Credit Officer 3 (single-level flow)", async () => {
    const id = await approved(false);
    const t = await openTaskOf(id);
    const ctx = await ctxFor(t.email!);
    await generateOffer(ctx, id);
    await uploadRequiredPack(ctx, id);
    await confirmClosing(ctx, id);
    await act(id, "SUBMIT_PACK", { contractStepsConfirmed: true });
    const co3 = await openTaskOf(id);
    expect(co3.stage).toBe("CO3_PACK_REVIEW");
    await act(id, "RETURN", { reason: "The domiciliation undertaking is unsigned." });
    const seq = await lastSeq(id);
    await act(id, "SUBMIT_PACK", { contractStepsConfirmed: true });
    expect(await stagesSince(id, seq)).toEqual(["CO3_PACK_REVIEW"]);
    expect((await openTaskOf(id)).assignee_id).toBe(co3.assignee_id);
  });

  it("Disbursement Officer 1 → credit reviewer for correction → the same Disbursement Officer 1", async () => {
    const id = await approved(true);
    await driveToDisbursementCheck(id);
    const do1 = await openTaskOf(id);
    await act(id, "SEND_FOR_CORRECTION", { reason: "The CRMS reference needs confirming by credit." });
    expect((await openTaskOf(id)).stage).toBe("DISBURSEMENT_CORRECTION");
    const seq = await lastSeq(id);
    await act(id, "RESUBMIT", {});
    expect(await stagesSince(id, seq)).toEqual(["DISBURSEMENT_CHECK"]);
    expect((await openTaskOf(id)).assignee_id).toBe(do1.assignee_id);
  });

  it("the progress step for a returned request is the step that returned it", () => {
    expect(journeyStep("INITIATOR_CORRECTION", "DISBURSEMENT_CHECK")).toBe(journeyStep("DISBURSEMENT_CHECK"));
    expect(journeyStep("INITIATOR_CORRECTION", "UNIT_HEAD_REVIEW")).toBe(journeyStep("UNIT_HEAD_REVIEW"));
    expect(journeyStep("INITIATOR_CORRECTION")).toBe(0);
    // Every two-level disbursement step is a disbursement step, not "business review".
    for (const s of ["PRE_DISBURSEMENT_REVIEW", "INITIAL_DISBURSEMENT_APPROVAL", "POST_DISBURSEMENT_DOCS", "PDO_REVIEW", "FINAL_BOOKING_INITIATION", "FINAL_BOOKING_APPROVAL"]) expect(journeyStep(s)).toBe(4);
  });
});
