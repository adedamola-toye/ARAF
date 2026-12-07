/**
 * Two-level disbursement (Dec 2026), retail. Level 1: DO1 initiates, DO2 approves with Core Banking confirmation.
 * Level 2: RM documents -> PDO -> DO1 initiates final booking -> DO2 approves. Maker-checker by person, cross-zone
 * Disbursement Officers (South <-> North, then the central team), PDO by Super Admin rules, no double counting.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { setCreditBureauForTests } from "@/server/altphones/integrations";
import { TestBureau } from "@/server/demo/altphones-scenario";
import { act, ctxFor, makePdf, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, approveRetailTemplates, createRetailCase, driveBusinessReview, driveCredit, driveToDisbursementCheck, syntheticConfig } from "@/server/demo/retail-scenario";
import { generateClosingDocuments } from "@/server/domain/closing-docs";
import { uploadDocument } from "@/server/domain/documents";
import { addDaysToDateString, lagosDate } from "@/server/time";
import { portfolio, portfolioScope } from "@/server/portfolio";
import { addPdoRule, endPdoRule, routingOverview, setCentralOfficer, setTwoLevelEnabled } from "@/server/domain/disbursement-routing";

const N = (n: number) => n * 100;
const today = () => lagosDate(new Date());

async function addStaff(email: string, name: string, role: string, region: string | null) {
  const id = (await db.query("INSERT INTO staff (email, full_name, region, business_unit, status) VALUES ($1,$2,$3,'Operations','ACTIVE') RETURNING id", [email, name, region])).rows[0].id as string;
  await db.query("INSERT INTO role_assignments (staff_id, role, active) VALUES ($1,$2,true)", [id, role]);
  return id;
}
const app = async (id: string) => (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];
const upload = async (id: string, email: string, category: string) => uploadDocument(await ctxFor(email), { applicationId: id, category, filename: `${category.toLowerCase()}.pdf`, data: makePdf(category) });

/** A Lagos (South) Vendor Financing request at Disbursement Officer 1. */
async function atDo1() {
  const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
  await approveRetailTemplates();
  await driveBusinessReview(id);
  await driveCredit(id);
  await generateClosingDocuments(id);
  await driveToDisbursementCheck(id);
  return id;
}
const DO1_INIT = { crmsLogged: true, disbursement: { dealNumber: "LD2634100001", ledgerAccount: "1020304050", initiationRef: "INIT-001", remarks: "Pack checked against the offer." } };

beforeEach(async () => {
  await resetDb();
  await db.query("UPDATE disbursement_settings SET two_level_enabled = true WHERE id = 1");
  setCreditBureauForTests(new TestBureau(700));
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
  // Officers by zone. The seeded synthetic officers form the central team.
  await addStaff("do1.kano@altbank.ng", "Musa Disburse-North", "DISBURSEMENT_OFFICER_1", "KANO");
  await addStaff("do2.kaduna@altbank.ng", "Hauwa Approve-North", "DISBURSEMENT_OFFICER_2", "KADUNA");
  await addStaff("do1.ibadan@altbank.ng", "Tayo Disburse-South", "DISBURSEMENT_OFFICER_1", "OYO");
  await addStaff("do2.lagos@altbank.ng", "Kemi Approve-South", "DISBURSEMENT_OFFICER_2", "LAGOS");
});
afterEach(() => setCreditBureauForTests(undefined));

describe("two-level disbursement", () => {
  it("runs the whole flow with maker-checker at both levels, cross-zone officers and no double counting", async () => {
    const id = await atDo1();
    expect((await app(id)).disbursement_flow).toBe("TWO_LEVEL");
    // A Lagos (South) request goes to a North Disbursement Officer 1.
    expect(await openTaskOf(id)).toMatchObject({ stage: "DISBURSEMENT_CHECK", email: "do1.kano@altbank.ng" });
    // The initiation needs the Core Banking deal number and the ledger account.
    await expect(act(id, "OKAY", { crmsLogged: true, disbursement: { ledgerAccount: "1020304050" } })).rejects.toMatchObject({ fields: { dealNumber: expect.any(String) } });
    await act(id, "OKAY", DO1_INIT);
    expect(await openTaskOf(id)).toMatchObject({ stage: "INITIAL_DISBURSEMENT_APPROVAL", email: "do2.kaduna@altbank.ng" });
    expect((await db.query("SELECT 1 FROM disbursements WHERE application_id = $1", [id])).rowCount).toBe(0); // not disbursed yet

    // DO2 must record the Core Banking confirmation and evidence.
    await expect(act(id, "APPROVE_DISBURSEMENT", { disbursement: { transactionRef: "FT26341ABCD", valueDate: today() } })).rejects.toThrow(/Upload the Core Banking confirmation/);
    await upload(id, "do2.kaduna@altbank.ng", "INITIAL_DISBURSEMENT_EVIDENCE");
    await act(id, "APPROVE_DISBURSEMENT", { disbursement: { transactionRef: "FT26341ABCD", valueDate: today() } });
    const d = (await db.query("SELECT amount_kobo, transaction_ref FROM disbursements WHERE application_id = $1", [id])).rows;
    expect(d).toEqual([{ amount_kobo: String(N(10_000_000)), transaction_ref: "FT26341ABCD" }]);
    // The RM gets an actionable task and an email.
    expect(await openTaskOf(id)).toMatchObject({ stage: "POST_DISBURSEMENT_DOCS", email: "rm.bola@altbank.ng" });
    expect((await db.query("SELECT 1 FROM notification_outbox WHERE kind = 'POST_DISBURSEMENT_REQUIRED' AND application_id = $1", [id])).rowCount).toBe(1);

    // Both post-disbursement documents are mandatory.
    await upload(id, "rm.bola@altbank.ng", "ASSET_DELIVERY_FORM");
    await expect(act(id, "SUBMIT_POST_DISBURSEMENT", {})).rejects.toThrow(/transaction receipt/);
    await upload(id, "rm.bola@altbank.ng", "TRANSACTION_RECEIPT");
    await act(id, "SUBMIT_POST_DISBURSEMENT", {});
    expect(await openTaskOf(id)).toMatchObject({ stage: "PDO_REVIEW", email: "pdo@altbank.ng" });

    // PDO returns with a reason; the RM must respond; the disbursement is not repeated.
    await expect(act(id, "RETURN", {})).rejects.toBeTruthy();
    await act(id, "RETURN", { reason: "The delivery form is not signed by the customer." });
    expect((await openTaskOf(id)).stage).toBe("POST_DISBURSEMENT_DOCS");
    await upload(id, "rm.bola@altbank.ng", "ASSET_DELIVERY_FORM");
    await expect(act(id, "SUBMIT_POST_DISBURSEMENT", {})).rejects.toMatchObject({ fields: { remarks: expect.any(String) } });
    await act(id, "SUBMIT_POST_DISBURSEMENT", { reason: "Uploaded the delivery form signed by the customer." });
    expect(await openTaskOf(id)).toMatchObject({ stage: "PDO_REVIEW", email: "pdo@altbank.ng" });
    await act(id, "VERIFY_DOCUMENTS", { reason: "Signed form and receipt match the facility." });
    const subs = (await db.query("SELECT outcome, remarks FROM post_disbursement_submissions WHERE application_id = $1 ORDER BY submitted_at", [id])).rows;
    expect(subs.map((s) => s.outcome)).toEqual(["RETURNED", "VERIFIED"]);
    expect(subs[1].remarks).toMatch(/signed by the customer/);

    // Level 2: DO1 initiates the final booking, DO2 approves with evidence.
    expect(await openTaskOf(id)).toMatchObject({ stage: "FINAL_BOOKING_INITIATION", email: "do1.kano@altbank.ng" });
    const booking = { bookingRef: "FAC26341001", principalKobo: N(10_000_000), firstDueDate: addDaysToDateString(today(), 30), branchName: "Ikeja", branchCode: "BR001", rmName: "Bola Adisa", daoCode: "DAO001", disbursementLedgerAccount: "Disbursement ledger", ledgerAccountNumber: "1020304050", repaymentMethod: "MONTHLY" as const };
    await act(id, "INITIATE_BOOKING", { facilityBooking: booking });
    expect(await openTaskOf(id)).toMatchObject({ stage: "FINAL_BOOKING_APPROVAL", email: "do2.kaduna@altbank.ng" });
    await expect(act(id, "APPROVE_BOOKING", {})).rejects.toThrow(/Final booking confirmation/);
    await upload(id, "do2.kaduna@altbank.ng", "FINAL_BOOKING_EVIDENCE");
    await act(id, "APPROVE_BOOKING", {});
    const fac = (await db.query("SELECT status, booking_ref FROM facilities WHERE application_id = $1", [id])).rows[0];
    expect(fac).toEqual({ status: "ACTIVE", booking_ref: "FAC26341001" });
    expect((await db.query("SELECT count(*)::int AS n FROM disbursements WHERE application_id = $1", [id])).rows[0].n).toBe(1); // final booking is not a second disbursement
    expect((await openTaskOf(id)).stage).toBe("COMPLETION");
    const legs = (await db.query("SELECT level, status, initiated_by <> approved_by AS separate FROM disbursement_legs WHERE application_id = $1 ORDER BY level", [id])).rows;
    expect(legs).toEqual([{ level: 1, status: "APPROVED", separate: true }, { level: 2, status: "APPROVED", separate: true }]);

    // Completion (Credit Officer 3 closure pack). Vendor Financing has a configured POS deployment task, so the RM
    // completes it; the delivery form already verified by the PDO counts as the delivery evidence.
    await act(id, "COMPLETE_PROCESS", {});
    expect(await openTaskOf(id)).toMatchObject({ stage: "FULFILMENT", email: "rm.bola@altbank.ng" });

    // Reporting counts the initial disbursement once.
    const p = await portfolio(db, await portfolioScope(db, (await db.query("SELECT id FROM staff WHERE email = 'superadmin@altbank.ng'")).rows[0].id), {}, new Date());
    expect(p.facts.filter((f) => f.id === id && f.disbursed)).toHaveLength(1);
  });

  it("the same person can never initiate and approve, even with both roles", async () => {
    const id = await atDo1();
    const kano = (await db.query("SELECT id FROM staff WHERE email = 'do1.kano@altbank.ng'")).rows[0].id;
    await db.query("INSERT INTO role_assignments (staff_id, role, active) VALUES ($1,'DISBURSEMENT_OFFICER_2',true)", [kano]);
    await db.query("UPDATE role_assignments SET active = false WHERE role = 'DISBURSEMENT_OFFICER_2' AND staff_id <> $1", [kano]);
    await act(id, "OKAY", DO1_INIT);
    const t = await openTaskOf(id);
    expect(t.stage).toBe("INITIAL_DISBURSEMENT_APPROVAL");
    expect(t.email).not.toBe("do1.kano@altbank.ng"); // excluded as the initiator: waits unassigned instead
    expect(t.email).toBeNull();
    await expect(db.query("UPDATE disbursement_legs SET status = 'APPROVED', approved_by = initiated_by WHERE application_id = $1", [id])).rejects.toThrow(/check/);
  });

  it("a North request goes to South officers; with nobody in the opposite zone it goes to the central team, never the same zone", async () => {
    // Move the RM's request to the North (Abuja).
    const id = await atDo1();
    expect((await openTaskOf(id)).email).toBe("do1.kano@altbank.ng");
    const id2 = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
    await db.query("UPDATE applications SET region = 'FCT (ABUJA)' WHERE id = $1", [id2]);
    await driveBusinessReview(id2);
    await driveCredit(id2);
    await generateClosingDocuments(id2);
    await driveToDisbursementCheck(id2);
    expect((await openTaskOf(id2)).email).toBe("do1.ibadan@altbank.ng");
    // No North DO1 available: the next South request goes to the central team (the seeded officer), not to a South officer.
    await db.query("UPDATE role_assignments SET active = false WHERE staff_id = (SELECT id FROM staff WHERE email = 'do1.kano@altbank.ng')");
    const id3 = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
    await driveBusinessReview(id3);
    await driveCredit(id3);
    await generateClosingDocuments(id3);
    await driveToDisbursementCheck(id3);
    expect((await openTaskOf(id3)).email).toBe("do1@altbank.ng");
  });

  it("without a PDO assignment rule the request waits visibly and the Super Admin is alerted; it never skips the PDO", async () => {
    await db.query("UPDATE pdo_routing_rules SET active = false");
    const id = await atDo1();
    await act(id, "OKAY", DO1_INIT);
    await upload(id, "do2.kaduna@altbank.ng", "INITIAL_DISBURSEMENT_EVIDENCE");
    await act(id, "APPROVE_DISBURSEMENT", { disbursement: { transactionRef: "FT26341WXYZ", valueDate: today() } });
    await upload(id, "rm.bola@altbank.ng", "ASSET_DELIVERY_FORM");
    await upload(id, "rm.bola@altbank.ng", "TRANSACTION_RECEIPT");
    const r = await act(id, "SUBMIT_POST_DISBURSEMENT", {});
    expect(r.message).toMatch(/No Pre-disbursement Officer assignment rule/);
    expect(await openTaskOf(id)).toMatchObject({ stage: "PDO_REVIEW", email: null });
    expect((await db.query("SELECT 1 FROM audit_events WHERE application_id = $1 AND action = 'TASK_UNASSIGNED_NO_ELIGIBLE_STAFF'", [id])).rowCount).toBeGreaterThan(0);
  });

  it("requests already past the offer pack keep the earlier flow", async () => {
    await db.query("UPDATE disbursement_settings SET two_level_enabled = false WHERE id = 1");
    const id = await atDo1();
    expect((await app(id)).disbursement_flow).toBeNull();
    await act(id, "OKAY", { crmsLogged: true });
    expect((await openTaskOf(id)).stage).toBe("DISBURSEMENT_BOOKING");
  });
  it("only a Super Admin changes routing; every change needs a reason, is audited and takes effect", async () => {
    const admin = await ctxFor("superadmin@altbank.ng");
    const pdo = (await db.query("SELECT id FROM staff WHERE email = 'pdo@altbank.ng'")).rows[0].id as string;
    const pdo2 = await addStaff("pdo.two@altbank.ng", "Second PDO (synthetic)", "PRE_DISBURSEMENT_OFFICER", null);
    await expect(addPdoRule(await ctxFor("rm.bola@altbank.ng"), { kind: "CENTRAL", value: "", staffId: pdo2, reason: "Cover the queue" })).rejects.toThrow(/Super Admin/);
    await expect(addPdoRule(admin, { kind: "CENTRAL", value: "", staffId: pdo2, reason: "" })).rejects.toThrow(/reason/i);
    await expect(addPdoRule(admin, { kind: "CENTRAL", value: "", staffId: (await db.query("SELECT id FROM staff WHERE email = 'rm.bola@altbank.ng'")).rows[0].id, reason: "Not a PDO" })).rejects.toThrow(/Pre-disbursement Officer/);
    // The originating RM's own rule beats the central rule.
    await addPdoRule(admin, { kind: "ORIGINATOR", value: "rm.bola@altbank.ng", staffId: pdo2, reason: "Bola's book sits with the second PDO" });
    await expect(addPdoRule(admin, { kind: "ORIGINATOR", value: "rm.bola@altbank.ng", staffId: pdo2, reason: "Duplicate rule" })).rejects.toThrow(/already exists/);
    const ov = await routingOverview(db);
    expect(ov.rules.map((r) => r.kind)).toEqual(["ORIGINATOR", "CENTRAL"]);
    const id = await atDo1();
    await act(id, "OKAY", DO1_INIT);
    await upload(id, "do2.kaduna@altbank.ng", "INITIAL_DISBURSEMENT_EVIDENCE");
    await act(id, "APPROVE_DISBURSEMENT", { disbursement: { transactionRef: "FT26341ROUT", valueDate: today() } });
    await upload(id, "rm.bola@altbank.ng", "ASSET_DELIVERY_FORM");
    await upload(id, "rm.bola@altbank.ng", "TRANSACTION_RECEIPT");
    await act(id, "SUBMIT_POST_DISBURSEMENT", {});
    expect((await openTaskOf(id)).email).toBe("pdo.two@altbank.ng");
    // Ending the rule sends the next request to the central PDO.
    await endPdoRule(admin, { id: ov.rules[0].id, reason: "Book moved back to central" });
    expect((await routingOverview(db)).rules.map((r) => r.staff_id)).toEqual([pdo]);
    // Central team and the two-level switch.
    const do1 = (await db.query("SELECT id FROM staff WHERE email = 'do1@altbank.ng'")).rows[0].id as string;
    await setCentralOfficer(admin, { staffId: do1, central: false, reason: "Moving to a zone" });
    expect((await routingOverview(db)).officers.find((o) => o.id === do1)?.central).toBe(false);
    await expect(setCentralOfficer(admin, { staffId: pdo, central: true, reason: "Wrong role" })).rejects.toThrow(/Disbursement Officer/);
    await setTwoLevelEnabled(admin, { enabled: false, reason: "Pause for training" });
    expect((await routingOverview(db)).settings.two_level_enabled).toBe(false);
    const audits = (await db.query("SELECT action FROM audit_events WHERE action IN ('PDO_RULE_ADDED','PDO_RULE_ENDED','DISBURSEMENT_CENTRAL_REMOVED','TWO_LEVEL_DISBURSEMENT_SWITCHED') ORDER BY occurred_at")).rows.map((r) => r.action);
    expect(audits).toEqual(["PDO_RULE_ADDED", "PDO_RULE_ENDED", "DISBURSEMENT_CENTRAL_REMOVED", "TWO_LEVEL_DISBURSEMENT_SWITCHED"]);
  });
});
