/**
 * Credit reviewers, the Pre-disbursement Officer and the Disbursement Officers see the customer repayment
 * account and disbursement ledger account submitted on a retail request (request page and officer desks).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { setCreditBureauForTests } from "@/server/altphones/integrations";
import { TestBureau } from "@/server/demo/altphones-scenario";
import { act, ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, approveRetailTemplates, createRetailCase, driveBusinessReview, driveCredit, drivePreDisbursement, driveToDisbursementCheck, passRetailCreditChecks, syntheticConfig } from "@/server/demo/retail-scenario";
import { saveRetailDraft } from "@/server/domain/retail";
import { submitApplication } from "@/server/domain/workflow";
import { generateClosingDocuments } from "@/server/domain/closing-docs";
import { retailAccountsView } from "@/server/domain/retail-accounts";
import { getCase } from "@/server/domain/views";
import { caseAccess } from "@/server/domain/access";
import { do1Desk, do2Desk, pdoDesk } from "@/server/desk";

const N = (n: number) => n * 100;
const REPAYMENT = { bankName: "Zenith Bank", accountNumber: "0123456789", accountName: "Amina Bello", branch: "Yaba", townCity: "Lagos" };
const LEDGER = "Disbursement ledger";

async function staffId(email: string) {
  return (await db.query("SELECT id FROM staff WHERE email = $1", [email])).rows[0].id as string;
}

beforeEach(async () => {
  await resetDb();
  await db.query("UPDATE disbursement_settings SET two_level_enabled = true WHERE id = 1");
  setCreditBureauForTests(new TestBureau(700));
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
});
afterEach(() => setCreditBureauForTests(undefined));

describe("submitted retail accounts", () => {
  it("reads the structured repayment account and ledger account, with the customer account number fallback", () => {
    expect(
      retailAccountsView({
        repayment_account: REPAYMENT,
        customer_account_number: "0123456789",
        disbursement_ledger_account: LEDGER,
      }),
    ).toEqual({
      repayment: REPAYMENT,
      customerAccountNumber: "0123456789",
      disbursementLedgerAccount: LEDGER,
    });
    expect(retailAccountsView({ repayment_account: null, customer_account_number: "0123456789", disbursement_ledger_account: null })).toEqual({
      repayment: { bankName: null, accountNumber: "0123456789", accountName: null, branch: null, townCity: null },
      customerAccountNumber: "0123456789",
      disbursementLedgerAccount: null,
    });
    expect(retailAccountsView({})).toEqual({ repayment: null, customerAccountNumber: null, disbursementLedgerAccount: null });
  });

  it("shows both accounts on the request and desk for credit reviewers, the PDO, DO1 and DO2", async () => {
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000), submit: false });
    const rm = await ctxFor("rm.bola@altbank.ng");
    await saveRetailDraft(rm, id, { data: {}, repaymentAccount: REPAYMENT });
    await passRetailCreditChecks(rm, id);
    await submitApplication(rm, id, randomUUID());
    await approveRetailTemplates();
    await driveBusinessReview(id);
    await driveCredit(id);
    await generateClosingDocuments(id);
    await driveToDisbursementCheck(id, new Date(), { stopAtPdo: true });

    // A credit reviewer who acted on the request can open it and read both submitted accounts.
    const creditEmail = (
      await db.query(
        `SELECT s.email FROM decisions d JOIN staff s ON s.id = d.actor_id
          WHERE d.application_id = $1 AND d.invalidated_at IS NULL
            AND d.stage IN ('FIRST_CREDIT_REVIEW','CREDIT_CORRECTION','SECOND_CREDIT_REVIEW','CX_CREDIT_REVIEW','UNIT_HEAD_REVIEW')
            AND d.action IN ('APPROVE','PROCEED','RECOMMEND')
          ORDER BY d.seq DESC LIMIT 1`,
        [id],
      )
    ).rows[0].email as string;
    expect(creditEmail).toBeTruthy();
    expect((await caseAccess(db, await staffId(creditEmail), id)).canView).toBe(true);
    const creditCase = await getCase(await ctxFor(creditEmail), id);
    expect(retailAccountsView(creditCase.app)).toMatchObject({ repayment: REPAYMENT, disbursementLedgerAccount: LEDGER });

    // PDO: the request and the desk card carry both accounts before sending to DO1.
    const pdoTask = await openTaskOf(id);
    expect(pdoTask).toMatchObject({ stage: "PRE_DISBURSEMENT_REVIEW" });
    const pdoCase = await getCase(await ctxFor(pdoTask.email!), id);
    expect(retailAccountsView(pdoCase.app)).toMatchObject({ repayment: REPAYMENT, disbursementLedgerAccount: LEDGER });
    const pdoCard = (await pdoDesk(db, await staffId(pdoTask.email!), new Date())).pre.find((c) => c.appId === id);
    expect(pdoCard).toMatchObject({
      repaymentBankName: REPAYMENT.bankName,
      repaymentAccountNumber: REPAYMENT.accountNumber,
      repaymentAccountName: REPAYMENT.accountName,
      disbursementLedgerAccount: LEDGER,
    });

    await drivePreDisbursement(id);

    // DO1: sees both accounts at the initial disbursement step.
    const do1Task = await openTaskOf(id);
    expect(do1Task).toMatchObject({ stage: "DISBURSEMENT_CHECK" });
    const do1Case = await getCase(await ctxFor(do1Task.email!), id);
    expect(retailAccountsView(do1Case.app)).toMatchObject({ repayment: REPAYMENT, disbursementLedgerAccount: LEDGER });
    const do1Card = (await do1Desk(db, await staffId(do1Task.email!), new Date())).initial.find((c) => c.appId === id);
    expect(do1Card).toMatchObject({
      repaymentBankName: REPAYMENT.bankName,
      repaymentAccountNumber: REPAYMENT.accountNumber,
      disbursementLedgerAccount: LEDGER,
    });

    await act(id, "OKAY", { crmsLogged: true, disbursement: { dealNumber: "LD2634100001", ledgerAccount: "1020304050", initiationRef: "INIT-001" } });

    // DO2: sees both accounts when approving the initial disbursement.
    const do2Task = await openTaskOf(id);
    expect(do2Task).toMatchObject({ stage: "INITIAL_DISBURSEMENT_APPROVAL" });
    const do2Case = await getCase(await ctxFor(do2Task.email!), id);
    expect(retailAccountsView(do2Case.app)).toMatchObject({ repayment: REPAYMENT, disbursementLedgerAccount: LEDGER });
    const do2Card = (await do2Desk(db, await staffId(do2Task.email!), new Date())).initial.find((c) => c.appId === id);
    expect(do2Card).toMatchObject({
      repaymentBankName: REPAYMENT.bankName,
      repaymentAccountNumber: REPAYMENT.accountNumber,
      disbursementLedgerAccount: LEDGER,
    });
  });
});
