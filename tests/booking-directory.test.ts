import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { importBranches, importStaffAttribution } from "@/server/domain/booking-directory";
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
  await importStaffAttribution(await admin(), { filename: "s.csv", data: csv("Email,DAO code,Branch codes,Default branch\nrm.bola@altbank.ng,dao-0042,0012;0105,0105\n"), dryRun: false });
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

  it("staff attribution: matches by email, checks DAO uniqueness and branch codes", async () => {
    await importBranches(await admin(), { filename: "b.csv", data: csv("Branch code,Branch name\n0012,Allen Avenue Ikeja\n"), dryRun: false });
    const bad = await importStaffAttribution(await admin(), {
      filename: "s.csv",
      data: csv("Email,DAO code,Branch codes\nnobody@altbank.ng,DAO-1,0012\nrm.bola@altbank.ng,DAO-7,0999\nco1@altbank.ng,DAO-7,0012\nco2@altbank.ng,DAO-7,0012\n"),
      dryRun: true,
    });
    expect(bad.errors.map((e) => e.message)).toEqual([
      expect.stringMatching(/not provisioned/),
      expect.stringMatching(/Unknown or closed branch/),
      expect.stringMatching(/also given to co1@altbank.ng/),
    ]);
    const ok = await importStaffAttribution(await admin(), { filename: "s.csv", data: csv("Email,DAO code,Branch codes\nrm.bola@altbank.ng,dao-0042,0012\n"), dryRun: false });
    expect(ok.updated).toBe(1);
    const s = (await db.query("SELECT dao_code FROM staff WHERE email = 'rm.bola@altbank.ng'")).rows[0];
    expect(s.dao_code).toBe("DAO-0042");
    expect((await db.query("SELECT action FROM audit_events WHERE action IN ('STAFF_ATTRIBUTION_UPDATED','BOOKING_DIRECTORY_IMPORTED') ORDER BY id")).rows.map((r) => r.action)).toEqual([
      "BOOKING_DIRECTORY_IMPORTED",
      "STAFF_ATTRIBUTION_UPDATED",
      "BOOKING_DIRECTORY_IMPORTED",
    ]);
  });

  it("without a directory entry the typed DAO Code is used and marked as typed", async () => {
    await vf();
    const { id } = await draft({ daoCode: "dao-1001" });
    expect((await app(id)).originator).toMatchObject({ daoCode: "DAO-1001", daoSource: "ENTERED", branchCode: null, email: "rm.bola@altbank.ng" });
  });

  it("with a directory entry the profile DAO Code wins and the branch must be one of the originator's", async () => {
    await vf();
    await loadDirectory();
    const { id } = await draft({ daoCode: "SOMETHING-ELSE" });
    expect((await app(id)).originator).toMatchObject({ daoCode: "DAO-0042", daoSource: "PROFILE", branchCode: "0105", branchName: "Wuse II Abuja" });
    const chosen = await draft({ branchCode: "0012" });
    expect((await app(chosen.id)).originator).toMatchObject({ branchCode: "0012" });
    await importBranches(await admin(), { filename: "b.csv", data: csv("Branch code,Branch name\n0777,Not Mine\n"), dryRun: false });
    await expect(draft({ branchCode: "0777" })).rejects.toThrow(/one of the branches/);
  });

  it("the attribution switch blocks submission until the directory has the originator; the snapshot is frozen at submission", async () => {
    await vf();
    await setSwitch(await admin(), "BOOKING_ATTRIBUTION_REQUIRED", true, "Directory loaded");
    await expect(createRetailCase(CASE)).rejects.toThrow(/not in the staff directory/);
    await loadDirectory();
    const id = await createRetailCase(CASE);
    expect((await openTaskOf(id)).stage).not.toBe("DRAFT");
    const frozen = (await app(id)).originator;
    expect(frozen).toMatchObject({ daoCode: "DAO-0042", daoSource: "PROFILE", branchCode: "0105" });
    // A later directory change does not rewrite a submitted facility.
    await importStaffAttribution(await admin(), { filename: "s.csv", data: csv("Email,DAO code\nrm.bola@altbank.ng,DAO-0099\n"), dryRun: false });
    expect((await app(id)).originator).toEqual(frozen);
  });
});
