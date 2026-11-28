import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { importBranches, importStaffAttribution, staffAttribution } from "@/server/domain/booking-directory";
import { createRetailDraft } from "@/server/domain/retail";
import { setSwitch } from "@/server/domain/switches";

const admin = () => ctxFor("superadmin@altbank.ng");
const csv = (s: string) => Buffer.from(s.replace(/\n/g, "\r\n"));
const app = async (id: string) => (await db.query("SELECT originator, initiator_id FROM applications WHERE id = $1", [id])).rows[0];
const CASE = { channel: "RM" as const, product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER" as const, amountKobo: 2_000_000_00, tenorMonths: 12, incomeBasisKobo: 10_000_000_00, proposedMonthlyKobo: 200_000_00 };
const vf = () => applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING", (c) => {
      for (const r of Object.values(c.profiles)) {
        if (!r) continue;
        r.dsr.maxPercent = "30";
        r.minTenorMonths = 12;
        r.maxTenorMonths = 36;
      }
    }));
const draft = async (o: { daoCode?: string; branchCode?: string } = {}) =>
  createRetailDraft(await ctxFor("rm.bola@altbank.ng"), { initiatorRole: "RM", productCode: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", applicantType: "ENTERPRISE", daoCode: o.daoCode ?? "DAO-TYPED", branchCode: o.branchCode ?? null });

async function loadDirectory() {
  await importBranches(await admin(), { filename: "b.csv", data: csv("Branch code,Branch name,Region,State,Active\n0012,Allen Avenue Ikeja,South West,Lagos,yes\n0105,Wuse II Abuja,North Central,FCT,yes\n"), dryRun: false });
  await importStaffAttribution(await admin(), { filename: "s.csv", data: csv("Email,Branch codes,Default branch\nrm.bola@altbank.ng,0012;0105,0105\n"), dryRun: false });
}

beforeEach(async () => {
  await resetDb();
});

describe("booking directories", () => {
  it("imports branches with leading zeros kept; preview writes nothing; bad rows are reported", async () => {
    const file = csv("Branch code,Branch name\n0012,Allen Avenue Ikeja\n0012,Duplicate\n00/9,Bad code\n0300,\n");
    const preview = await importBranches(await admin(), { filename: "b.csv", data: file, dryRun: true });
    expect(preview.errors.map((e) => e.row)).toEqual([3, 4, 5]);
    expect((await db.query("SELECT count(*)::int AS n FROM branches")).rows[0].n).toBe(0);
    const ok = await importBranches(await admin(), { filename: "b.csv", data: csv("Branch code,Branch name\n0012,Allen Avenue Ikeja\n"), dryRun: false });
    expect(ok).toMatchObject({ created: 1, errors: [] });
    expect((await db.query("SELECT code FROM branches")).rows.map((r) => r.code)).toEqual(["0012"]);
  });

  it("only a Super Admin can load directory files", async () => {
    await expect(importBranches(await ctxFor("rm.bola@altbank.ng"), { filename: "b.csv", data: csv("Branch code,Branch name\n0012,Allen\n"), dryRun: true })).rejects.toThrow(/Super Admin/);
  });

  it("staff branches: matches by email and checks branch codes", async () => {
    await importBranches(await admin(), { filename: "b.csv", data: csv("Branch code,Branch name\n0012,Allen Avenue Ikeja\n"), dryRun: false });
    const bad = await importStaffAttribution(await admin(), {
      filename: "s.csv",
      data: csv("Email,Branch codes,Default branch\nnobody@altbank.ng,0012,\nrm.bola@altbank.ng,0999,\nco1@altbank.ng,0012,0777\nco2@altbank.ng,,\n"),
      dryRun: true,
    });
    expect(bad.errors.map((e) => e.message)).toEqual([
      expect.stringMatching(/not provisioned/),
      expect.stringMatching(/Unknown or closed branch/),
      expect.stringMatching(/not one of their branches/),
      expect.stringMatching(/No branch codes/),
    ]);
    const ok = await importStaffAttribution(await admin(), { filename: "s.csv", data: csv("Email,Branch codes\nrm.bola@altbank.ng,0012\n"), dryRun: false });
    expect(ok.updated).toBe(1);
    expect((await db.query("SELECT branch_code, is_default FROM staff_branches")).rows).toEqual([{ branch_code: "0012", is_default: true }]);
  });

  it("the DAO Code is always the one the originator enters, and the next request is pre-filled with it", async () => {
    await vf();
    const { id } = await draft({ daoCode: "dao-0042" });
    expect((await app(id)).originator).toMatchObject({ daoCode: "DAO-0042", daoSource: "ENTERED", branchCode: null, email: "rm.bola@altbank.ng" });
    expect((await staffAttribution(db, (await app(id)).initiator_id)).lastDaoCode).toBe("DAO-0042");
    await expect(draft({ daoCode: "" })).rejects.toThrow(/DAO code/);
  });

  it("with branches loaded, the branch must be one of the originator's; the default is used when none is chosen", async () => {
    await vf();
    await loadDirectory();
    const { id } = await draft({ daoCode: "DAO-0042" });
    expect((await app(id)).originator).toMatchObject({ daoCode: "DAO-0042", branchCode: "0105", branchName: "Wuse II Abuja" });
    const chosen = await draft({ branchCode: "0012" });
    expect((await app(chosen.id)).originator).toMatchObject({ branchCode: "0012" });
    await importBranches(await admin(), { filename: "b.csv", data: csv("Branch code,Branch name\n0777,Not Mine\n"), dryRun: false });
    await expect(draft({ branchCode: "0777" })).rejects.toThrow(/one of the branches/);
  });

  it("the branch switch blocks submission until the originator has a branch; the snapshot is frozen at submission", async () => {
    await vf();
    await setSwitch(await admin(), "BOOKING_ATTRIBUTION_REQUIRED", true, "Branch list loaded");
    await expect(createRetailCase(CASE)).rejects.toThrow(/branch is not in the staff branch list/);
    await loadDirectory();
    const id = await createRetailCase(CASE);
    expect((await openTaskOf(id)).stage).not.toBe("DRAFT");
    const frozen = (await app(id)).originator;
    expect(frozen).toMatchObject({ daoCode: "DAO-1001", daoSource: "ENTERED", branchCode: "0105" });
    // A later branch change does not rewrite a submitted facility.
    await importStaffAttribution(await admin(), { filename: "s.csv", data: csv("Email,Branch codes\nrm.bola@altbank.ng,0012\n"), dryRun: false });
    expect((await app(id)).originator).toEqual(frozen);
  });
});
