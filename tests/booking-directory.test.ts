import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { staffAttribution } from "@/server/domain/booking-directory";
import { createRetailDraft, saveRetailDraft } from "@/server/domain/retail";
import { createDraft, submitApplication } from "@/server/domain/workflow";
import { normaliseBranchCode } from "@/lib/branch";

const app = async (id: string) => (await db.query("SELECT originator, initiator_id FROM applications WHERE id = $1", [id])).rows[0];
const CASE = { channel: "RM" as const, product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER" as const, amountKobo: 2_000_000_00, tenorMonths: 12, incomeBasisKobo: 10_000_000_00, proposedMonthlyKobo: 200_000_00 };
const vf = () =>
  applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING", (c) => {
    for (const r of Object.values(c.profiles)) {
      if (!r) continue;
      r.dsr.maxPercent = "30";
      r.minTenorMonths = 12;
      r.maxTenorMonths = 36;
    }
  }));
const draft = async (o: { daoCode?: string; branchCode?: string | null } = {}) =>
  createRetailDraft(await ctxFor("rm.bola@altbank.ng"), { initiatorRole: "RM", productCode: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", applicantType: "ENTERPRISE", daoCode: o.daoCode ?? "DAO-0042", branchCode: o.branchCode === undefined ? "0012" : o.branchCode });

beforeEach(async () => {
  await resetDb();
});

describe("booking attribution entered by the originator", () => {
  it("branch codes keep their leading zeros and are checked for format", () => {
    expect(normaliseBranchCode(" 0012 ")).toBe("0012");
    expect(normaliseBranchCode("ab01")).toBe("AB01");
    expect(normaliseBranchCode("00/9")).toBeNull();
    expect(normaliseBranchCode("1234567890123")).toBeNull();
  });

  it("records the DAO and Branch Codes typed on the request and pre-fills the next request with them", async () => {
    await vf();
    const { id } = await draft({ daoCode: "dao-0042", branchCode: "0012" });
    expect((await app(id)).originator).toMatchObject({ daoCode: "DAO-0042", branchCode: "0012", email: "rm.bola@altbank.ng" });
    expect(await staffAttribution(db, (await app(id)).initiator_id)).toMatchObject({ lastDaoCode: "DAO-0042", lastBranchCode: "0012" });
    await expect(draft({ daoCode: "" })).rejects.toThrow(/DAO code/);
    await expect(draft({ branchCode: "00/9" })).rejects.toThrow(/Branch Code/);
  });

  it("a request cannot be submitted without a Branch Code; it can be added on the draft", async () => {
    await vf();
    const { id } = await draft({ branchCode: null });
    const rm = await ctxFor("rm.bola@altbank.ng");
    await saveRetailDraft(rm, id, { data: { branchCode: "" } });
    await expect(submitApplication(rm, id, "submit-no-branch-1")).rejects.toThrow(/Branch Code/);
    const wb = await createDraft(rm, { daoCode: "DAO-0042", initiatorRole: "RM", applicantType: "ENTERPRISE" });
    expect((await app(wb.id)).originator).toMatchObject({ branchCode: null });
  });

  it("the snapshot is frozen at submission with the codes on the draft", async () => {
    await vf();
    const id = await createRetailCase(CASE);
    expect((await openTaskOf(id)).stage).not.toBe("DRAFT");
    expect((await app(id)).originator).toMatchObject({ daoCode: "DAO-1001", branchCode: "0001" });
  });
});
