import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { applyConfig, syntheticConfig, createRetailCase, driveBusinessReview, driveCredit, approveRetailTemplates, driveToBooking, payAndReconcile, completeAll } from "@/server/demo/retail-scenario";
import { openTaskOf } from "@/server/demo/scenario";

beforeEach(async () => {
  await resetDb();
});

describe("smoke", () => {
  it("VF RM end to end", async () => {
    await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
    await approveRetailTemplates();
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: 1_000_000_000, tenorMonths: 12, incomeBasisKobo: 1_000_000_000, proposedMonthlyKobo: 100_000_000 });
    expect((await openTaskOf(id)).stage).toBe("TEAM_LEAD_REVIEW");
    await driveBusinessReview(id);
    expect((await openTaskOf(id)).stage).toBe("FIRST_CREDIT_REVIEW");
    await driveCredit(id);
    expect((await openTaskOf(id)).stage).toBe("OFFER_PREPARATION");
    await driveToBooking(id);
    // Booking records the disbursement: the RM's post-disbursement documents come next (no separate reconciliation).
    expect((await openTaskOf(id)).stage).toBe("FULFILMENT");
    expect(await payAndReconcile(id)).toBeNull();
    await completeAll(id);
    const app = (await db.query("SELECT stage, status FROM applications WHERE id = $1", [id])).rows[0];
    expect(app).toEqual({ stage: "COMPLETED", status: "COMPLETED" });
    // After the documents: the credit reviewer, Disbursement Officer 1 confirms, Disbursement Officer 2 closes.
    const after = (await db.query("SELECT t.stage, t.assignee_id FROM tasks t WHERE application_id = $1 ORDER BY seq", [id])).rows as { stage: string; assignee_id: string }[];
    const tail = after.map((t) => t.stage).slice(-4);
    expect(tail).toEqual(["FULFILMENT", "COMPLETION", "DISBURSEMENT_CONFIRMATION", "DISBURSEMENT_CLOSURE"]);
    const do1 = after.find((t) => t.stage === "DISBURSEMENT_CONFIRMATION")!.assignee_id;
    const do2 = after.find((t) => t.stage === "DISBURSEMENT_CLOSURE")!.assignee_id;
    expect(do1).toBeTruthy();
    expect(do2).toBeTruthy();
    expect(do1).not.toBe(do2);
  });
});
