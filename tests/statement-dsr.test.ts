import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, makePdf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, INITIATORS, passRetailCreditChecks, syntheticConfig } from "@/server/demo/retail-scenario";
import { uploadDocument } from "@/server/domain/documents";
import { submitApplication } from "@/server/domain/workflow";
import { config } from "@/server/config";
import { setPericulumFetchForTests } from "@/server/integrations/periculum/client";
import { fixtureFetch, resetFixtureVendor } from "@/server/integrations/periculum/fixtures";
import { processStatementAnalysis } from "@/server/domain/statement-analysis";
import { retailReadiness, saveRetailDraft } from "@/server/domain/retail";
import { savedIntelligence } from "@/server/domain/financial-intelligence";
import { addDaysToDateString, lagosDate } from "@/server/time";

const N = (n: number) => n * 100;
let saved: string | undefined;

beforeEach(async () => {
  await resetDb();
  saved = process.env.PERICULUM_ENABLED;
  process.env.PERICULUM_ENABLED = "true";
  resetFixtureVendor();
  setPericulumFetchForTests((url, init) => fixtureFetch(url, init));
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
});
afterEach(() => {
  setPericulumFetchForTests(null);
  if (saved === undefined) delete process.env.PERICULUM_ENABLED;
  else process.env.PERICULUM_ENABLED = saved;
});

const STATEMENT = "PERICULUM-FIXTURE bank=Sterling Bank;account=0123456789;name=AMINA BELLO;kind=BUSINESS;turnover=2000000;months=6;start=2026-05";

async function draftWithStatement(statement = STATEMENT, pages = 1) {
  const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", type: "ENTERPRISE", amountKobo: N(2_000_000), tenorMonths: 12, submit: false, skipDocs: ["BANK_STATEMENT"] });
  const rm = await ctxFor(INITIATORS.RM);
  const today = lagosDate(new Date());
  await uploadDocument(rm, { applicationId: id, category: "BANK_STATEMENT", filename: "statement.pdf", data: makePdf(statement, pages), meta: { coverageFrom: addDaysToDateString(today, -400), coverageTo: addDaysToDateString(today, -1) } });
  await passRetailCreditChecks(rm, id);
  return { id, rm };
}

async function runWorker() {
  let t = Date.now();
  for (let i = 0; i < 12; i++) {
    t += config.periculum.pollIntervalMs + 1000;
    await processStatementAnalysis(new Date(t));
    if (!Number((await db.query("SELECT count(*) AS n FROM fi_statements WHERE status IN ('PENDING','SUBMITTING','SUBMISSION_UNCERTAIN','UPLOADED','PROCESSING')")).rows[0].n)) break;
  }
}

const on = () => db.query("UPDATE feature_switches SET enabled = true WHERE key = 'ARAF_STATEMENT_DSR'");

describe("ARAF calculates affordability from the bank statements", () => {
  it("is off by default: the RM's typed figures are used, as today", async () => {
    const { id } = await draftWithStatement();
    const r = await retailReadiness(db, id, new Date());
    expect(r.statement).toBeNull();
    expect(r.preliminary?.dsr).toBeTruthy();
  });

  const appRow = async (id: string) => (await db.query("SELECT stage, analysis_hold FROM applications WHERE id = $1", [id])).rows[0];
  const memos = async (id: string) => Number((await db.query("SELECT count(*) AS n FROM documents WHERE application_id = $1 AND category = 'GENERATED_CREDIT_MEMO' AND superseded_at IS NULL", [id])).rows[0].n);
  const notes = async (id: string) => (await db.query<{ title: string; body: string }>("SELECT title, body FROM notifications WHERE application_id = $1 AND kind = 'STATEMENT_ANALYSIS' ORDER BY created_at", [id])).rows;

  it("when on: Submit analyses the statements, holds the request, writes the credit memo, then sends it to the Team Lead", async () => {
    await on();
    const { id, rm } = await draftWithStatement();
    let r = await retailReadiness(db, id, new Date());
    expect(r.statement?.state).toBe("NOT_STARTED");
    // Not yet read does not stop the RM pressing Submit, and the RM is never asked to start it.
    expect(r.blockers.join(" ")).not.toMatch(/bank statements/);
    expect(r.preliminary).toBeNull();
    // No field asks the RM for income, turnover or the cap turnover any more.
    for (const k of ["incomeBasisKobo", "annualInflowKobo", "statedMonthlyTurnoverKobo", "turnoverForCapKobo"]) expect(r.fieldErrors[k]).toBeUndefined();

    // Typing an income changes nothing: ARAF uses the statements.
    const cur = (await db.query("SELECT data FROM application_versions WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1", [id])).rows[0]?.data ?? {};
    await saveRetailDraft(rm, id, { data: { ...cur, incomeBasisKobo: N(999_000_000), existingObligations: [] } });

    const held = await submitApplication(rm, id, randomUUID());
    expect(held.message).toMatch(/ARAF is analysing the bank statements/);
    let row = await appRow(id);
    expect(row.stage).toBe("DRAFT");
    expect(row.analysis_hold.state).toBe("ANALYSING");
    expect((await retailReadiness(db, id, new Date())).statement?.state).toBe("READING");
    // Nothing can change while ARAF analyses.
    await expect(saveRetailDraft(rm, id, { data: cur })).rejects.toThrow(/analysing/i);
    await expect(submitApplication(rm, id, randomUUID())).rejects.toThrow(/already analysing/);

    await runWorker();
    row = await appRow(id);
    expect(row.analysis_hold).toBeNull();
    expect(row.stage).not.toBe("DRAFT");
    expect(await memos(id)).toBe(1);
    expect((await notes(id)).map((n) => n.title).join(" ")).toMatch(/Submitted with ARAF's credit memo/);

    r = await retailReadiness(db, id, new Date());
    expect(r.statement?.state).toBe("READY");
    const stored = (await db.query("SELECT inputs FROM retail_assessments WHERE application_id = $1 AND kind = 'PRELIMINARY' AND superseded_at IS NULL", [id])).rows[0].inputs;
    expect(stored.incomeBasisKobo).toBe(r.statement?.incomeMonthlyKobo ?? r.statement?.annualInflowKobo);
    expect(stored.incomeBasisKobo).not.toBe(N(999_000_000));
    const audits = (await db.query<{ action: string }>("SELECT action FROM audit_events WHERE application_id = $1", [id])).rows.map((x) => x.action);
    expect(audits).toEqual(expect.arrayContaining(["SUBMISSION_HELD_FOR_ANALYSIS", "CREDIT_MEMO_SAVED", "SUBMISSION_COMPLETED_AFTER_ANALYSIS"]));
  });

  it("splits a statement above the page ceiling into parts, analyses every part and merges them into one account", async () => {
    const previous = process.env.PERICULUM_MAX_PAGES;
    process.env.PERICULUM_MAX_PAGES = "2";
    try {
      await on();
      const { id, rm } = await draftWithStatement(STATEMENT, 3);
      const held = await submitApplication(rm, id, randomUUID());
      expect(held.message).toMatch(/ARAF is analysing the bank statements/);
      await runWorker();
      const row = await appRow(id);
      expect(row.analysis_hold).toBeNull();
      expect(row.stage).not.toBe("DRAFT");
      expect((await retailReadiness(db, id, new Date())).statement?.state).toBe("READY");

      const parts = (
        await db.query<{ status: string; part_count: number; page_count: number; filename: string; part_storage_key: string | null }>(
          `SELECT s.status, s.part_count, s.page_count, s.filename, s.part_storage_key
             FROM fi_statements s JOIN fi_analyses a ON a.id = s.analysis_id
            WHERE a.application_id = $1 ORDER BY s.filename`,
          [id],
        )
      ).rows;
      expect(parts).toHaveLength(2);
      expect(parts.every((p) => p.status === "PROCESSED" && p.part_count === 2 && p.page_count === 2 && p.part_storage_key === null)).toBe(true);
      expect(parts.map((p) => p.filename)).toEqual(["statement (part 1 of 2).pdf", "statement (part 2 of 2).pdf"]);
      const analysis = (await db.query<{ id: string }>("SELECT id FROM fi_analyses WHERE application_id = $1 ORDER BY version DESC LIMIT 1", [id])).rows[0];
      expect(await savedIntelligence(db, analysis.id)).toMatchObject({ complete: true, statementsAnalysed: 2, uniqueAccounts: 1 });
    } finally {
      if (previous === undefined) delete process.env.PERICULUM_MAX_PAGES;
      else process.env.PERICULUM_MAX_PAGES = previous;
    }
  });

  it("when the DSR is above the limit, the request comes back to the RM with the memo and the reason", async () => {
    await on();
    const { id, rm } = await draftWithStatement(`${STATEMENT};loanRepayment=1500000`);
    await submitApplication(rm, id, randomUUID());
    await runWorker();
    const row = await appRow(id);
    expect(row.stage).toBe("DRAFT");
    expect(row.analysis_hold).toBeNull();
    expect(await memos(id)).toBe(1);
    const n = await notes(id);
    const back = n.find((x) => /Back to you/.test(x.title));
    expect(back?.body).toMatch(/DSR of [\d.]+%, above the/);
    // The RM can change the request again.
    const cur = (await db.query("SELECT data FROM application_versions WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1", [id])).rows[0]?.data ?? {};
    await saveRetailDraft(rm, id, { data: cur });

    // Submitting again analyses again, even with the same statements: a fresh call, nothing reused.
    await submitApplication(rm, id, randomUUID());
    expect((await appRow(id)).analysis_hold.state).toBe("ANALYSING");
    const runs = (await db.query<{ version: number; reused: number }>("SELECT a.version, (SELECT count(*) FROM fi_statements s WHERE s.analysis_id = a.id AND s.status = 'REUSED')::int AS reused FROM fi_analyses a WHERE a.application_id = $1 ORDER BY a.version", [id])).rows;
    expect(runs.map((x) => x.version)).toEqual([1, 2]);
    expect(runs[1].reused).toBe(0);
    await runWorker();
    expect((await appRow(id)).analysis_hold).toBeNull();
    expect(await memos(id)).toBe(1); // the memo is replaced by the new version, the earlier one is kept
  });

  it("when ARAF cannot read the statements, the request comes back to the RM without a memo", async () => {
    await on();
    const { id, rm } = await draftWithStatement(`${STATEMENT};status=FAILED`);
    await submitApplication(rm, id, randomUUID());
    await runWorker();
    const row = await appRow(id);
    expect(row.stage).toBe("DRAFT");
    expect(row.analysis_hold).toBeNull();
    expect(await memos(id)).toBe(0);
    expect((await notes(id)).some((x) => /Back to you/.test(x.title))).toBe(true);

    // A vendor-side processing failure does not lock the RM out: submitting again retries the same statements.
    const r = await retailReadiness(db, id, new Date());
    expect(r.statement?.state).toBe("NEEDS_ATTENTION");
    expect(r.statement?.retryable).toBe(true);
    expect(r.blockers.join(" ")).not.toMatch(/bank statement/i);
    const again = await submitApplication(rm, id, randomUUID());
    expect(again.message).toMatch(/ARAF is analysing the bank statements/);
    expect((await appRow(id)).analysis_hold.state).toBe("ANALYSING");
    const runs = (await db.query<{ version: number }>("SELECT version FROM fi_analyses WHERE application_id = $1 ORDER BY version", [id])).rows;
    expect(runs.map((x) => x.version)).toEqual([1, 2]);
  });

  it("after a partly completed analysis, replacing the unreadable statement lets the RM submit again for a fresh analysis", async () => {
    await on();
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", type: "ENTERPRISE", amountKobo: N(2_000_000), tenorMonths: 12, submit: false, skipDocs: ["BANK_STATEMENT"] });
    const rm = await ctxFor(INITIATORS.RM);
    const today = lagosDate(new Date());
    const meta = { coverageFrom: addDaysToDateString(today, -400), coverageTo: addDaysToDateString(today, -1) };
    await uploadDocument(rm, { applicationId: id, category: "BANK_STATEMENT", filename: "statement-1.pdf", data: makePdf(STATEMENT), meta });
    const unreadable = await uploadDocument(rm, { applicationId: id, category: "BANK_STATEMENT", filename: "statement-2.pdf", data: makePdf(`${STATEMENT};status=FAILED`), meta });
    await passRetailCreditChecks(rm, id);

    await submitApplication(rm, id, randomUUID());
    await runWorker();
    expect((await appRow(id)).analysis_hold).toBeNull();
    expect((await appRow(id)).stage).toBe("DRAFT");
    expect((await retailReadiness(db, id, new Date())).statement?.state).toBe("NEEDS_ATTENTION");
    expect((await db.query<{ status: string }>("SELECT status FROM fi_analyses WHERE application_id = $1 ORDER BY version DESC LIMIT 1", [id])).rows[0].status).toBe("PARTIALLY_COMPLETED");
    await expect(submitApplication(rm, id, randomUUID())).rejects.toThrow(/could not read one or more bank statements/);

    await uploadDocument(rm, { applicationId: id, category: "BANK_STATEMENT", filename: "statement-2-fixed.pdf", data: makePdf(`${STATEMENT};account=9999999999`), meta, replacesDocumentId: unreadable.id });
    expect((await retailReadiness(db, id, new Date())).statement?.state).toBe("NOT_STARTED");

    const held = await submitApplication(rm, id, randomUUID());
    expect(held.message).toMatch(/ARAF is analysing the bank statements/);
    const holding = await appRow(id);
    expect(holding.analysis_hold.state).toBe("ANALYSING");
    expect(holding.analysis_hold.analysisId).toBeTruthy();
    await runWorker();
    expect((await appRow(id)).analysis_hold).toBeNull();
    expect((await appRow(id)).stage).not.toBe("DRAFT");
    expect((await retailReadiness(db, id, new Date())).statement?.state).toBe("READY");
  });
});
