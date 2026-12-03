/**
 * Team Lead coverage (Dec 2026): a Super Admin maps anyone as a Team Lead for one or more states and, optionally,
 * teams. With no team, the Team Lead covers every RM in those states; one named for the RM's exact team is preferred.
 * Requests already waiting for a Team Lead are assigned as soon as coverage exists.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, staffId, syntheticConfig } from "@/server/demo/retail-scenario";
import { coverRmWithTeamLead, removeTeamLead, revokeRole, saveTeamLeadCoverage } from "@/server/domain/admin";
import { teamLeadBoard } from "@/server/domain/team-leads";

beforeEach(resetDb);

const N = (n: number) => n * 100;
const vf = () => applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
const vfCase = () => createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(10_000_000), tenorMonths: 12, incomeBasisKobo: N(10_000_000), proposedMonthlyKobo: N(1_000_000) });
const app = async (id: string) => (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];

async function waitingCase() {
  await vf();
  const admin = await ctxFor("superadmin@altbank.ng");
  await revokeRole(admin, { staffId: await staffId("tl.lagos@altbank.ng"), role: "TEAM_LEAD" });
  const id = await vfCase();
  const t = await openTaskOf(id);
  expect(t.stage).toBe("TEAM_LEAD_REVIEW");
  expect(t.assignee_id).toBeNull();
  return { admin, id };
}

describe("Team Lead coverage", () => {
  it("makes someone a Team Lead for a state with no team; waiting requests in that state are assigned at once", async () => {
    const { admin, id } = await waitingCase();
    const ife = await staffId("do.ife@altbank.ng");
    const r = await saveTeamLeadCoverage(admin, { staffId: ife, states: ["LAGOS"], teams: [] });
    expect(r).toEqual({ granted: true, assigned: 1 });
    expect((await openTaskOf(id)).email).toBe("do.ife@altbank.ng");
    expect((await app(id)).team_lead_id).toBe(ife);
    const a = (await db.query("SELECT details FROM audit_events WHERE action = 'TEAM_LEAD_COVERAGE_CHANGED'")).rows;
    expect(a[0].details.after).toEqual({ states: ["LAGOS"], teams: [] });
  });

  it("a Team Lead named for the RM's team is chosen before a state-wide one; another team's lead is never used", async () => {
    await vf();
    const admin = await ctxFor("superadmin@altbank.ng");
    await saveTeamLeadCoverage(admin, { staffId: await staffId("do.ife@altbank.ng"), states: ["LAGOS"], teams: [] });
    const id = await vfCase();
    expect((await openTaskOf(id)).email).toBe("tl.lagos@altbank.ng");
    // Team-specific lead for another team only: the state-wide lead takes it.
    await revokeRole(admin, { staffId: await staffId("tl.lagos@altbank.ng"), role: "TEAM_LEAD" });
    const id2 = await vfCase();
    expect((await openTaskOf(id2)).email).toBe("do.ife@altbank.ng");
  });

  it("covers several states and several teams", async () => {
    const { admin, id } = await waitingCase();
    const team = (await app(id)).team as string;
    await saveTeamLeadCoverage(admin, { staffId: await staffId("do.ife@altbank.ng"), states: ["OYO", "LAGOS"], teams: ["RETAIL-OYO", team.toLowerCase()] });
    expect((await openTaskOf(id)).email).toBe("do.ife@altbank.ng");
    const ra = (await db.query("SELECT region, regions, teams FROM role_assignments WHERE staff_id = $1 AND role = 'TEAM_LEAD' AND active", [await staffId("do.ife@altbank.ng")])).rows[0];
    expect(ra.regions).toEqual(["OYO", "LAGOS"]);
    expect(ra.teams).toEqual(["RETAIL-OYO", team.toUpperCase()]);
  });

  it("the board lists RMs with no Team Lead; one step covers them", async () => {
    const { admin, id } = await waitingCase();
    const ife = await staffId("do.ife@altbank.ng");
    await saveTeamLeadCoverage(admin, { staffId: ife, states: ["OYO"], teams: [] });
    expect((await openTaskOf(id)).assignee_id).toBeNull();
    const before = await teamLeadBoard(db);
    const bola = await staffId("rm.bola@altbank.ng");
    expect(before.uncovered.map((r) => r.id)).toContain(bola);
    expect(before.waitingReviews).toBe(1);
    const r = await coverRmWithTeamLead(admin, ife, bola);
    expect(r.assigned).toBe(1);
    const after = await teamLeadBoard(db);
    expect(after.uncovered.map((x) => x.id)).not.toContain(bola);
    expect(after.leads.find((l) => l.staffId === ife)!.rms.map((x) => x.id)).toContain(bola);
    expect(after.waitingReviews).toBe(0);
  });

  it("only a Super Admin can map Team Leads, never themselves, and a state is required", async () => {
    await vf();
    const ife = await staffId("do.ife@altbank.ng");
    await expect(saveTeamLeadCoverage(await ctxFor("rm.bola@altbank.ng"), { staffId: ife, states: ["LAGOS"], teams: [] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const admin = await ctxFor("superadmin@altbank.ng");
    await expect(saveTeamLeadCoverage(admin, { staffId: admin.actor!.staffId, states: ["LAGOS"], teams: [] })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveTeamLeadCoverage(admin, { staffId: ife, states: [], teams: [] })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(saveTeamLeadCoverage(admin, { staffId: ife, states: ["ATLANTIS"], teams: [] })).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("removing a Team Lead sends their open review to another Team Lead in scope", async () => {
    await vf();
    const admin = await ctxFor("superadmin@altbank.ng");
    const id = await vfCase();
    expect((await openTaskOf(id)).email).toBe("tl.lagos@altbank.ng");
    await saveTeamLeadCoverage(admin, { staffId: await staffId("do.ife@altbank.ng"), states: ["LAGOS"], teams: [] });
    await removeTeamLead(admin, await staffId("tl.lagos@altbank.ng"));
    expect((await openTaskOf(id)).email).toBe("do.ife@altbank.ng");
  });
});
