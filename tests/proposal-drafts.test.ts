import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { proposalDrafts, withDrafts } from "@/server/domain/proposal-drafts";
import { loadRetailState } from "@/server/domain/retail";

beforeEach(async () => {
  await resetDb();
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
});

describe("ARAF drafts the proposal sections it can state from the request", () => {
  it("drafts purpose and terms, obligations, DSR inputs and vendor from saved facts only, in plain British English", async () => {
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", type: "ENTERPRISE", amountKobo: 2_000_000_00, tenorMonths: 12, submit: false });
    const d = await proposalDrafts(db, id, new Date());
    expect(d.financingPurpose).toMatch(/^Vendor Financing of ₦2,000,000\.00 over 12 months/);
    expect(d.vendorAndInvoice).toMatch(/^Payment goes to Synthetic Distributors Ltd/);
    expect(d.obligationsAndRepaymentSource).toMatch(/Repayments will come from the customer's business income\.$/);
    expect(d.assessmentInputs).toMatch(/DSR is [\d.]+% against a limit of [\d.]+%\.$/);
    for (const t of Object.values(d)) {
      expect(t).not.toMatch(/[\u2013\u2014]|\s-\s|undefined|null|NaN/);
      expect(t).not.toMatch(/\b(organiz|color|center)/i);
    }
  });

  it("never overwrites what the RM wrote, and only fills empty sections", () => {
    const r = withDrafts({ financingPurpose: "My own words.", assessmentInputs: "  " }, { financingPurpose: "ARAF text", assessmentInputs: "ARAF DSR text", vendorAndInvoice: "ARAF vendor text" });
    expect(r.content.financingPurpose).toBe("My own words.");
    expect(r.content.assessmentInputs).toBe("ARAF DSR text");
    expect(r.content.vendorAndInvoice).toBe("ARAF vendor text");
    expect(r.drafted).toEqual(["assessmentInputs", "vendorAndInvoice"]);
  });

  it("drafts nothing it has no facts for", async () => {
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", type: "ENTERPRISE", amountKobo: 2_000_000_00, tenorMonths: 12, submit: false });
    await db.query("UPDATE applications SET financing_structure = NULL WHERE id = $1", [id]);
    const { version } = await loadRetailState(db, id);
    await db.query("UPDATE application_versions SET data = data - 'purpose' WHERE id = $1", [version!.id]);
    expect((await loadRetailState(db, id)).data.purpose).toBeFalsy();
    const d = await proposalDrafts(db, id, new Date());
    expect(d.financingPurpose).toBeUndefined();
    expect(d.vendorAndInvoice).toBeTruthy(); // the vendor fact still exists
  });
});
