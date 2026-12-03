/**
 * Disbursement team's document list: the call memo / evidence of visit is mandatory at origination for every
 * product; the RM's monitoring pledge, the Altmall line-of-business confirmation and the customer's repayment
 * undertaking are tick-boxes in the closing pack, counted before the pack can go forward and before disbursement.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { act, ctxFor, makePdf, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, driveBusinessReview, driveCredit, syntheticConfig } from "@/server/demo/retail-scenario";
import { generateOffer } from "@/server/domain/offer";
import { uploadDocument } from "@/server/domain/documents";
import { CONFIRMATION_CODES, checklistStatus, missingRequired, setClosingConfirmation } from "@/server/domain/closing-checklist";
import { effectiveConfig } from "@/server/domain/products";
import { outstandingDocsReport } from "@/server/domain/outstanding-docs";

beforeEach(resetDb);

const N = (n: number) => n * 100;
const RM = "rm.bola@altbank.ng";
const newCase = (skipDocs?: string[]) =>
  createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000), skipDocs });

describe("call memo at origination", () => {
  it("every product and customer type requires it, whatever the saved configuration says", async () => {
    for (const p of ["VENDOR_FINANCING", "ALT_POWER", "ALT_DRIVE"]) {
      await applyConfig(p, syntheticConfig(p as never));
      const cfg = (await effectiveConfig(db, p, new Date()))!.config;
      for (const prof of Object.values(cfg.profiles)) {
        if (!prof) continue;
        expect(prof.documents.find((d) => d.code === "CALL_MEMO")).toMatchObject({ requirement: "MANDATORY", stage: "SUBMISSION" });
      }
    }
  });

  it("a request without it cannot be submitted", async () => {
    await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
    const err = await newCase(["CALL_MEMO"]).then(() => null, (e) => e);
    expect(err).toBeTruthy();
    expect(JSON.stringify(err.fields ?? err.details ?? {})).toMatch(/call memo or evidence of your visit/i);
  });
});

describe("closing-pack confirmations", () => {
  async function atOffer() {
    await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
    const id = await newCase();
    await driveBusinessReview(id);
    await driveCredit(id);
    return id;
  }

  it("are outstanding until the initiator ticks them; the pack cannot go forward without them", async () => {
    const id = await atOffer();
    const app = (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];
    const missing = await missingRequired(db, app);
    expect(missing).toEqual(expect.arrayContaining(["RM pledge to monitor facility performance", "Customer's line of business confirmed on Altmall", "Customer's undertaking to ensure timely repayment"]));

    const t = await openTaskOf(id);
    const ctx = await ctxFor(t.email!);
    await generateOffer(ctx, id);
    for (const c of ["SIGNED_OFFER", "KYC", "PRE_DISBURSEMENT", "GSI_FORM", "REMITA_MANDATE", "UNDATED_CHEQUES", "KAFALA_BOND", "DOMICILIATION_UNDERTAKING", "INSURANCE_SIGNED"]) {
      await uploadDocument(ctx, { applicationId: id, category: c, filename: `${c}.pdf`, data: makePdf(c) });
    }
    await expect(act(id, "SUBMIT_PACK", { contractStepsConfirmed: true })).rejects.toThrow(/RM pledge to monitor/);
    const report = await outstandingDocsReport(db, { all: true, regions: null }, new Date());
    expect(report.rows.find((r) => r.id === id)!.outstanding).toContain("Customer's undertaking to ensure timely repayment");

    // Only the initiator can tick.
    await expect(setClosingConfirmation(await ctxFor("superadmin@altbank.ng"), id, "RM_MONITORING_PLEDGE", true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const rm = await ctxFor(RM);
    for (const code of CONFIRMATION_CODES) await setClosingConfirmation(rm, id, code, true);
    const st = await checklistStatus(db, app);
    const pledge = st.find((s) => s.code === "RM_MONITORING_PLEDGE")!;
    expect(pledge.onFile).toBe(true);
    expect(pledge.confirmation?.by).toBeTruthy();
    expect((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE application_id = $1 AND action = 'CLOSING_CONFIRMATION_GIVEN'", [id])).rows[0].n).toBe(3);

    // Withdrawn → outstanding again; ticked → the pack goes forward.
    await setClosingConfirmation(rm, id, "REPAYMENT_UNDERTAKING", false);
    expect(await missingRequired(db, app)).toContain("Customer's undertaking to ensure timely repayment");
    await setClosingConfirmation(rm, id, "REPAYMENT_UNDERTAKING", true);
    await act(id, "SUBMIT_PACK", { contractStepsConfirmed: true });
    expect((await db.query("SELECT stage FROM applications WHERE id = $1", [id])).rows[0].stage).not.toBe("OFFER_PREPARATION");
    // Locked once the pack has moved on.
    await expect(setClosingConfirmation(rm, id, "REPAYMENT_UNDERTAKING", false)).rejects.toThrow(/offer pack is being prepared/);
  });
});
