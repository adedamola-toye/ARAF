/**
 * The Insurance desk: every request with final (Divisional Head) approval drops onto one queue for the Insurance Desk
 * Officer, who processes the Takaful insurance, uploads the evidence and confirms. The RM never processes insurance.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, makePdf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, driveBusinessReview, driveCredit, syntheticConfig, uploadRequiredPack } from "@/server/demo/retail-scenario";
import { uploadDocument } from "@/server/domain/documents";
import { CONFIRMATION_CODES, checklistStatus, missingRequired, setClosingConfirmation } from "@/server/domain/closing-checklist";
import { generateOffer } from "@/server/domain/offer";
import { act } from "@/server/demo/scenario";
import { deskInsuranceState, INSURANCE_DESK_START, insuranceDeskQueue, onInsuranceDesk } from "@/server/domain/insurance";
import { caseAccess } from "@/server/domain/access";

const N = (n: number) => n * 100;
const DESK = "insurance.desk@altbank.ng";
const staffId = async (email: string) => (await db.query("SELECT id FROM staff WHERE email = $1", [email])).rows[0].id as string;
const newCase = () => createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
const approved = async () => {
  const id = await newCase();
  await driveBusinessReview(id);
  await driveCredit(id);
  return id;
};

beforeEach(async () => {
  await resetDb();
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
});

describe("Insurance desk", () => {
  it("collects every approved request, oldest first; nothing before final approval; one drops off once confirmed", async () => {
    const pending = await newCase();
    await driveBusinessReview(pending); // still in credit: not on the desk
    const first = await approved();
    const second = await approved();
    expect(await onInsuranceDesk(db, pending)).toBe(false);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).toEqual([first, second]);

    // Every Insurance Desk Officer is told; the desk officer can open the request. The e-mail carries the instruction to copy.
    expect((await db.query("SELECT 1 FROM notifications n JOIN staff s ON s.id = n.recipient_id WHERE n.kind = 'INSURANCE_TO_CONFIRM' AND n.application_id = $1 AND s.email = $2", [first, DESK])).rowCount).toBe(1);
    const mail = (await db.query("SELECT body_text FROM notification_outbox WHERE kind = 'INSURANCE_TO_CONFIRM' AND application_id = $1", [first])).rows[0];
    expect(mail.body_text).toMatch(/Instruction to copy:/);
    expect(mail.body_text).toMatch(/001NGN2202770007/);
    const access = await caseAccess(db, await staffId(DESK), first);
    expect(access.canView).toBe(true);
    expect(access.capacities).toContain("INSURANCE_DESK");

    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: first, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, first, "INSURANCE_TRANSACTIONS", true);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).toEqual([second]);
    expect((await insuranceDeskQueue(db, { done: true })).map((r) => [r.id, r.confirmed_by])).toEqual([[first, "Ibrahim Insurance-Desk (synthetic)"]]);
    const app = (await db.query("SELECT * FROM applications WHERE id = $1", [first])).rows[0];
    expect(await missingRequired(db, app)).not.toContain("Takaful insurance confirmed by the Insurance desk");
    // The desk cannot upload once it is confirmed, and a request not on the desk cannot be confirmed.
    await expect(uploadDocument(desk, { applicationId: first, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "again.pdf", data: makePdf("x") })).rejects.toThrow();
    await expect(setClosingConfirmation(desk, pending, "INSURANCE_TRANSACTIONS", true)).rejects.toThrow(/not waiting on the Insurance desk/);
  });

  it("keeps a confirmed request in history after completion or closure, and drops rejected, withdrawn or expired ones", async () => {
    const id = await approved();
    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, id, "INSURANCE_TRANSACTIONS", true);
    for (const stage of ["COMPLETED", "CLOSED"]) {
      await db.query("UPDATE applications SET stage = $2 WHERE id = $1", [id, stage]);
      expect((await insuranceDeskQueue(db, { done: true })).map((r) => r.id)).toContain(id);
      expect((await insuranceDeskQueue(db)).map((r) => r.id)).not.toContain(id);
    }
    for (const stage of ["REJECTED", "WITHDRAWN", "EXPIRED"]) {
      await db.query("UPDATE applications SET stage = $2 WHERE id = $1", [id, stage]);
      expect((await insuranceDeskQueue(db, { done: true })).map((r) => r.id)).not.toContain(id);
    }
  });

  it("the desk can upload the Noor Takaful certificate after completion or closure, but not payment evidence", async () => {
    const id = await approved();
    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, id, "INSURANCE_TRANSACTIONS", true);
    for (const stage of ["COMPLETED", "CLOSED"]) {
      await db.query("UPDATE applications SET stage = $2 WHERE id = $1", [id, stage]);
      await expect(uploadDocument(desk, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "again.pdf", data: makePdf("again") })).rejects.toThrow();
      await expect(uploadDocument(desk, { applicationId: id, category: "INSURANCE_EVIDENCE", filename: "ins.pdf", data: makePdf("ins") })).rejects.toThrow();
      await uploadDocument(desk, { applicationId: id, category: "INSURANCE_SIGNED", filename: `cert-${stage}.pdf`, data: makePdf(stage) });
    }
    await db.query("UPDATE applications SET stage = 'REJECTED' WHERE id = $1", [id]);
    await expect(uploadDocument(desk, { applicationId: id, category: "INSURANCE_SIGNED", filename: "cert-rejected.pdf", data: makePdf("rejected") })).rejects.toThrow();
  });

  it("the RM can submit the pack once the desk confirms, before the insurer issues the certificate", async () => {
    const id = await approved();
    const rm = await ctxFor("rm.bola@altbank.ng");
    await generateOffer(rm, id);
    await uploadRequiredPack(rm, id);
    for (const code of CONFIRMATION_CODES) if (code !== "INSURANCE_TRANSACTIONS") await setClosingConfirmation(rm, id, code, true);
    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, id, "INSURANCE_TRANSACTIONS", true);
    // The desk confirms when the money moves; the Noor Takaful certificate follows when the insurer issues it.
    const app = (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];
    expect((await checklistStatus(db, app)).find((i) => i.code === "INSURANCE_SIGNED")).toMatchObject({ onFile: false, required: true, deskHandled: true });
    expect(await missingRequired(db, app)).not.toContain("Noor Takaful certificate (The Alternative Bank as first-loss payee) · Insurance desk");
    await act(id, "SUBMIT_PACK", { contractStepsConfirmed: true });
    expect((await db.query("SELECT stage FROM applications WHERE id = $1", [id])).rows[0].stage).not.toBe("OFFER_PREPARATION");
  });

  it("keeps requests that reached offer preparation before the cutover on the desk until insurance is confirmed", async () => {
    const { deskInsuranceState } = await import("@/server/domain/insurance");
    const start = (await db.query("SELECT desk_start_at FROM insurance_settings WHERE id = 1")).rows[0].desk_start_at as Date;
    const old = await approved();
    await db.query("UPDATE tasks SET entered_at = $2 WHERE application_id = $1 AND stage = 'OFFER_PREPARATION'", [old, new Date(new Date(start).getTime() - 1000)]);
    expect(await onInsuranceDesk(db, old)).toBe(true);
    expect((await deskInsuranceState(db, old)).byDesk).toBe(true);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).toContain(old);
    const oldApp = (await db.query("SELECT * FROM applications WHERE id = $1", [old])).rows[0];
    expect(await missingRequired(db, oldApp)).toContain("Takaful insurance confirmed by the Insurance desk");

    const rm = await ctxFor("rm.bola@altbank.ng");
    await expect(uploadDocument(rm, { applicationId: old, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "t.pdf", data: makePdf("t") })).rejects.toThrow();
    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: old, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, old, "INSURANCE_TRANSACTIONS", true);
    expect(await onInsuranceDesk(db, old)).toBe(false);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).not.toContain(old);

    const current = await approved();
    expect(await onInsuranceDesk(db, current)).toBe(true);
    expect((await deskInsuranceState(db, current)).byDesk).toBe(true);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).toContain(current);
  });

  it("the RM cannot process insurance; a declined request leaves the desk", async () => {
    const id = await approved();
    const rm = await ctxFor("rm.bola@altbank.ng");
    await expect(setClosingConfirmation(rm, id, "INSURANCE_TRANSACTIONS", true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(uploadDocument(rm, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "t.pdf", data: makePdf("t") })).rejects.toThrow();
    // The pack waits for the desk, not for the RM.
    const app = (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];
    expect(await missingRequired(db, app)).toContain("Takaful insurance confirmed by the Insurance desk");
    await db.query("UPDATE applications SET stage = 'WITHDRAWN', status = 'WITHDRAWN' WHERE id = $1", [id]);
    expect(await onInsuranceDesk(db, id)).toBe(false);
    expect(await insuranceDeskQueue(db)).toEqual([]);
  });

  it("with nobody on the Insurance desk the Super Admin is alerted and can confirm it", async () => {
    await db.query("UPDATE role_assignments SET active = false WHERE role = 'INSURANCE_DESK_OFFICER'");
    const id = await approved();
    const sa = await staffId("superadmin@altbank.ng");
    // Nobody on the desk: the Super Admin receives the prompt itself (in-app and e-mail) and treats it.
    const prompt = (await db.query("SELECT body FROM notifications WHERE kind = 'INSURANCE_TO_CONFIRM' AND application_id = $1 AND recipient_id = $2", [id, sa])).rows;
    expect(prompt).toHaveLength(1);
    expect(prompt[0].body).toMatch(/nobody holds the Insurance Desk Officer role/);
    const sent = (await db.query("SELECT to_addresses FROM notification_outbox WHERE kind = 'INSURANCE_TO_CONFIRM' AND application_id = $1", [id])).rows;
    expect(sent).toHaveLength(1);
    expect(sent[0].to_addresses).toContain("superadmin@altbank.ng");
    expect(sent[0].to_addresses).not.toContain(DESK);
    const admin = await ctxFor("superadmin@altbank.ng");
    await uploadDocument(admin, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(admin, id, "INSURANCE_TRANSACTIONS", true);
    expect(await onInsuranceDesk(db, id)).toBe(false);

    // Once the Super Admin provisions an Insurance Desk Officer, the next prompt goes to the desk, not the Super Admin.
    await db.query("UPDATE role_assignments SET active = true WHERE role = 'INSURANCE_DESK_OFFICER'");
    const next = await approved();
    const to = (await db.query("SELECT s.email FROM notifications n JOIN staff s ON s.id = n.recipient_id WHERE n.kind = 'INSURANCE_TO_CONFIRM' AND n.application_id = $1", [next])).rows.map((r) => r.email);
    expect(to).toEqual([DESK]);
  });
});

describe("customer funds", () => {
  it("from the start the originator confirms they told the customer (once, audited)", async () => {
    const { confirmCustomerFundingAdvice } = await import("@/server/domain/insurance");
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000), submit: false });
    await expect(confirmCustomerFundingAdvice(await ctxFor("tl.lagos@altbank.ng"), id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const rm = await ctxFor("rm.bola@altbank.ng");
    await confirmCustomerFundingAdvice(rm, id);
    await confirmCustomerFundingAdvice(rm, id);
    const a = (await db.query("SELECT reason FROM audit_events WHERE application_id = $1 AND action = 'INSURANCE_FUNDING_ADVISED'", [id])).rows;
    expect(a).toHaveLength(1);
    expect(a[0].reason).toMatch(/₦100,000\.00 \(1% of ₦10,000,000\.00 requested\)/);
  });

  it("no money to debit: the request is stepped down and not treated until the desk confirms; then it resumes by itself", async () => {
    const { recordInsuranceNoFunds, notifyDeskCustomerFunded } = await import("@/server/domain/insurance");
    const id = await approved();
    const rmEmail = "rm.bola@altbank.ng";
    await expect(recordInsuranceNoFunds(await ctxFor(rmEmail), id, "")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(notifyDeskCustomerFunded(await ctxFor(rmEmail), id)).rejects.toThrow(/not stepped down/);
    const desk = await ctxFor(DESK);
    await recordInsuranceNoFunds(desk, id, "Balance ₦0.00 at 10:40");
    let a = (await db.query("SELECT suspended_at, suspension_reason, insurance_no_funds_at FROM applications WHERE id = $1", [id])).rows[0];
    expect(a.suspended_at).toBeTruthy();
    expect(a.suspension_reason).toMatch(/no money in the customer's AltBank account/);
    expect((await insuranceDeskQueue(db))[0].no_funds_at).toBeTruthy();
    // Not treated: the RM's pack actions are paused.
    const { act } = await import("@/server/demo/scenario");
    await expect(act(id, "SUBMIT_PACK", { contractStepsConfirmed: true })).rejects.toThrow(/suspended/);
    const rmNote = (await db.query("SELECT n.body FROM notifications n JOIN staff s ON s.id = n.recipient_id WHERE n.kind = 'INSURANCE_NO_FUNDS' AND n.application_id = $1 AND s.email = $2", [id, rmEmail])).rows;
    expect(rmNote[0].body).toMatch(/will not be treated until the customer credits/);
    await expect(recordInsuranceNoFunds(desk, id, "")).rejects.toMatchObject({ code: "CONFLICT" });
    // The RM tells the desk; the desk debits and confirms; the hold lifts by itself.
    await notifyDeskCustomerFunded(await ctxFor(rmEmail), id);
    expect((await db.query("SELECT 1 FROM notifications n JOIN staff s ON s.id = n.recipient_id WHERE n.kind = 'INSURANCE_CUSTOMER_FUNDED' AND n.application_id = $1 AND s.email = $2", [id, DESK])).rowCount).toBe(1);
    // With an officer on the desk, the Super Admin is not prompted.
    expect((await db.query("SELECT 1 FROM notifications n JOIN staff s ON s.id = n.recipient_id WHERE n.kind IN ('INSURANCE_TO_CONFIRM', 'INSURANCE_CUSTOMER_FUNDED') AND n.application_id = $1 AND s.email = 'superadmin@altbank.ng'", [id])).rowCount).toBe(0);
    await uploadDocument(desk, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, id, "INSURANCE_TRANSACTIONS", true);
    a = (await db.query("SELECT suspended_at, suspension_reason, insurance_no_funds_at FROM applications WHERE id = $1", [id])).rows[0];
    expect(a).toEqual({ suspended_at: null, suspension_reason: null, insurance_no_funds_at: null });
    expect((await db.query("SELECT 1 FROM audit_events WHERE application_id = $1 AND action = 'INSURANCE_HOLD_LIFTED'", [id])).rowCount).toBe(1);
  });

  it("a suspension for another reason is left in place when the insurance is confirmed", async () => {
    const { recordInsuranceNoFunds } = await import("@/server/domain/insurance");
    const id = await approved();
    await db.query("UPDATE applications SET suspended_at = now(), suspension_reason = 'Fraud review by Head of Retail Sales' WHERE id = $1", [id]);
    const desk = await ctxFor(DESK);
    await recordInsuranceNoFunds(desk, id, "");
    await uploadDocument(desk, { applicationId: id, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, id, "INSURANCE_TRANSACTIONS", true);
    const a = (await db.query("SELECT suspended_at, suspension_reason, insurance_no_funds_at FROM applications WHERE id = $1", [id])).rows[0];
    expect(a.suspended_at).toBeTruthy();
    expect(a.suspension_reason).toBe("Fraud review by Head of Retail Sales");
    expect(a.insurance_no_funds_at).toBeNull();
  });
});

describe("one office handles insurance", () => {
  it("only the Insurance desk uploads insurance documents; the RM, CO3 and PDO cannot; the desk's confirmation satisfies their checks", async () => {
    const { driveToDisbursementCheck } = await import("@/server/demo/retail-scenario");
    const { preSteps } = await import("@/server/domain/pdo-desk");
    const { openTaskOf } = await import("@/server/demo/scenario");
    const { generateClosingDocuments } = await import("@/server/domain/closing-docs");
    await db.query("UPDATE disbursement_settings SET two_level_enabled = true");
    const id = await approved();
    const rm = await ctxFor("rm.bola@altbank.ng");
    for (const c of ["INSURANCE_PAYMENT_EVIDENCE", "INSURANCE_SIGNED", "INSURANCE_EVIDENCE"])
      await expect(uploadDocument(rm, { applicationId: id, category: c, filename: `${c}.pdf`, data: makePdf(c) })).rejects.toThrow();
    // The desk uploads the evidence and the certificate, then confirms.
    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: id, category: "INSURANCE_SIGNED", filename: "cert.pdf", data: makePdf("cert") });
    const certBy = (await db.query("SELECT uploaded_role FROM documents WHERE application_id = $1 AND category = 'INSURANCE_SIGNED'", [id])).rows[0].uploaded_role;
    expect(certBy).toBe("INSURANCE_DESK_OFFICER");
    // The pack goes on to the Pre-disbursement Officer once the desk confirms (the helper has the desk do it).
    await generateClosingDocuments(id);
    await driveToDisbursementCheck(id, new Date(), { stopAtPdo: true });
    const pdo = await openTaskOf(id);
    expect(pdo.stage).toBe("PRE_DISBURSEMENT_REVIEW");
    await expect(uploadDocument(await ctxFor(pdo.email!), { applicationId: id, category: "INSURANCE_EVIDENCE", filename: "ins.pdf", data: makePdf("ins") })).rejects.toThrow();
    const app = (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];
    const step = (await preSteps(db, app)).find((s) => s.key === "INSURANCE")!;
    expect(step).toMatchObject({ label: "Insurance confirmed by the Insurance desk", done: true });
  });

  it("with the instruction switched off, Credit Officer 3 and the PDO keep their own insurance evidence", async () => {
    const { deskInsuranceState } = await import("@/server/domain/insurance");
    await db.query("UPDATE insurance_settings SET enabled = false");
    const id = await approved();
    expect((await deskInsuranceState(db, id)).byDesk).toBe(false);
    await expect(uploadDocument(await ctxFor(DESK), { applicationId: id, category: "INSURANCE_SIGNED", filename: "cert.pdf", data: makePdf("cert") })).rejects.toThrow();
  });
});

describe("Insurance desk start (12am WAT, 15 December 2026)", () => {
  /** Move a request's final approval to just before the desk started. */
  const approvedBeforeStart = async (id: string) =>
    db.query("UPDATE tasks SET entered_at = $2 WHERE application_id = $1 AND stage = 'OFFER_PREPARATION'", [id, new Date(INSURANCE_DESK_START.getTime() - 60_000)]);

  it("requests that reached offer preparation before the start are still handled by the desk, not the RM", async () => {
    expect(INSURANCE_DESK_START.toISOString()).toBe("2026-12-14T23:00:00.000Z"); // 12am WAT, 15 December 2026
    const before = await approved();
    const after = await approved();
    await approvedBeforeStart(before);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).toEqual([before, after]);
    expect(await onInsuranceDesk(db, before)).toBe(true);
    expect((await deskInsuranceState(db, before)).byDesk).toBe(true);
    expect((await deskInsuranceState(db, after)).byDesk).toBe(true);

    const rm = await ctxFor("rm.bola@altbank.ng");
    await expect(uploadDocument(rm, { applicationId: before, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "t.pdf", data: makePdf("t") })).rejects.toThrow();
    await expect(setClosingConfirmation(rm, before, "INSURANCE_TRANSACTIONS", true)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const desk = await ctxFor(DESK);
    await uploadDocument(desk, { applicationId: before, category: "INSURANCE_PAYMENT_EVIDENCE", filename: "takaful.pdf", data: makePdf("paid") });
    await setClosingConfirmation(desk, before, "INSURANCE_TRANSACTIONS", true);
    expect((await insuranceDeskQueue(db)).map((r) => r.id)).toEqual([after]);
    expect((await insuranceDeskQueue(db, { done: true })).map((r) => r.id)).toContain(before);
    await expect(setClosingConfirmation(rm, after, "INSURANCE_TRANSACTIONS", true)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
