/**
 * Outstanding documents report: requests at offer pack or disbursement stage, what the initiator still owes,
 * grouped by the initiator's team, Team Lead and Unit Head; scoped to the viewer.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, makePdf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, driveBusinessReview, driveCredit, syntheticConfig } from "@/server/demo/retail-scenario";
import { uploadDocument } from "@/server/domain/documents";
import ExcelJS from "exceljs";
import { outstandingDocsReport, outstandingDocsXlsx, outstandingScope } from "@/server/domain/outstanding-docs";

beforeEach(resetDb);

const N = (n: number) => n * 100;
const RM = "rm.bola@altbank.ng";
const staffId = async (email: string) => (await db.query<{ id: string }>("SELECT id FROM staff WHERE email = $1", [email])).rows[0].id;

async function atOfferStage() {
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
  const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
  await driveBusinessReview(id);
  await driveCredit(id);
  return id;
}

describe("outstanding documents report", () => {
  it("lists what the initiator still owes at offer pack stage, grouped by team, and drops items once uploaded", async () => {
    const id = await atOfferStage();
    const admin = await outstandingScope(db, await staffId("superadmin@altbank.ng"));
    expect(admin).toEqual({ all: true, regions: null });
    let r = await outstandingDocsReport(db, admin, new Date());
    const row = r.rows.find((x) => x.id === id)!;
    expect(row.stage).toBe("OFFER_PREPARATION");
    expect(row.outstanding).toContain("Signed offer letter");
    expect(row.unitHead).toBeTruthy();
    const team = r.teams.find((t) => t.team === row.team)!;
    expect(team.initiators.map((p) => p.name)).toContain(row.initiator);
    expect(team.outstandingItems).toBeGreaterThanOrEqual(row.outstanding.length);

    const before = row.outstanding.length;
    await uploadDocument(await ctxFor(RM), { applicationId: id, category: "SIGNED_OFFER", filename: "signed.pdf", data: makePdf("signed") });
    r = await outstandingDocsReport(db, admin, new Date());
    const after = r.rows.find((x) => x.id === id)!;
    expect(after.outstanding).not.toContain("Signed offer letter");
    expect(after.outstanding.length).toBe(before - 1);

    // The Excel download has the summary, the team breakdown and one row per request.
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await outstandingDocsXlsx(r, new Date(), "Bank-wide")) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "By team", "Requests"]);
    const req = wb.getWorksheet("Requests")!;
    expect(req.getRow(1).getCell(1).value).toBe("Reference");
    const refs = req.getColumn(1).values.slice(2);
    expect(refs).toContain(after.ref);
    expect(wb.getWorksheet("By team")!.rowCount).toBeGreaterThan(1);
  });

  it("an initiator sees their own requests; an unrelated initiator sees none of them", async () => {
    const id = await atOfferStage();
    const mine = await outstandingDocsReport(db, await outstandingScope(db, await staffId(RM)), new Date());
    expect(mine.rows.map((x) => x.id)).toContain(id);
    const other = (await db.query<{ id: string }>("SELECT s.id FROM staff s JOIN role_assignments ra ON ra.staff_id = s.id AND ra.active AND ra.role = 'RM' WHERE s.email <> $1 LIMIT 1", [RM])).rows[0];
    if (other) {
      const theirs = await outstandingDocsReport(db, { all: false, staffId: other.id }, new Date());
      expect(theirs.rows.map((x) => x.id)).not.toContain(id);
    }
  });
});
