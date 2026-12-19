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
import { processStatementAnalysis, startDraftAnalysis } from "@/server/domain/statement-analysis";
import { retailReadiness, saveRetailDraft } from "@/server/domain/retail";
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

async function draftWithStatement() {
  const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", type: "ENTERPRISE", amountKobo: N(2_000_000), tenorMonths: 12, submit: false, skipDocs: ["BANK_STATEMENT"] });
  const rm = await ctxFor(INITIATORS.RM);
  const today = lagosDate(new Date());
  await uploadDocument(rm, { applicationId: id, category: "BANK_STATEMENT", filename: "statement.pdf", data: makePdf(STATEMENT), meta: { coverageFrom: addDaysToDateString(today, -400), coverageTo: addDaysToDateString(today, -1) } });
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

  it("when on: submission waits until ARAF has read the statements, then the DSR uses the statement figures, never the typed ones", async () => {
    await on();
    const { id, rm } = await draftWithStatement();
    let r = await retailReadiness(db, id, new Date());
    expect(r.statement?.state).toBe("NOT_STARTED");
    expect(r.blockers).toContain("Ask ARAF to read the bank statements so it can work out affordability.");
    expect(r.preliminary).toBeNull();
    await expect(submitApplication(rm, id, randomUUID())).rejects.toThrow(/not ready|read the bank statements/);

    // Only the RM preparing the request can start it from the draft.
    await expect(startDraftAnalysis(await ctxFor("superadmin@altbank.ng"), id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await startDraftAnalysis(rm, id);
    expect((await retailReadiness(db, id, new Date())).statement?.state).toBe("READING");
    await runWorker();

    r = await retailReadiness(db, id, new Date());
    expect(r.statement?.state).toBe("READY");
    expect(r.statement?.incomeMonthlyKobo).toBeGreaterThan(0);
    const dsrFromStatements = r.preliminary?.dsr?.percent;
    expect(dsrFromStatements).toBeTruthy();
    // No field asks the RM for income, turnover or the cap turnover any more.
    for (const k of ["incomeBasisKobo", "annualInflowKobo", "statedMonthlyTurnoverKobo", "turnoverForCapKobo"]) expect(r.fieldErrors[k]).toBeUndefined();

    // Typing a different income changes nothing.
    const cur = (await db.query("SELECT data FROM application_versions WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1", [id])).rows[0]?.data ?? {};
    await saveRetailDraft(rm, id, { data: { ...cur, incomeBasisKobo: N(999_000_000), existingObligations: [] } });
    expect((await retailReadiness(db, id, new Date())).preliminary?.dsr?.percent).toBe(dsrFromStatements);

    await submitApplication(rm, id, randomUUID());
    const stored = (await db.query("SELECT inputs FROM retail_assessments WHERE application_id = $1 AND kind = 'PRELIMINARY' AND superseded_at IS NULL", [id])).rows[0].inputs;
    expect(stored.incomeBasisKobo).toBe(r.statement?.incomeMonthlyKobo ?? r.statement?.annualInflowKobo);
    expect(stored.incomeBasisKobo).not.toBe(N(999_000_000));
  });
});
