import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { ctxFor } from "@/server/demo/scenario";
import { audits, resetDb, staffId } from "./helpers";
import {
  companionFor,
  companionHistory,
  companionRoster,
  ensureCompanion,
  experiencePrefs,
  guideProgress,
  reassignCompanion,
  recordExperience,
  recordGuide,
  teamLoad,
  teamMembers,
  updateTeamMember,
} from "@/server/domain/araf-team";
import { isEnabled } from "@/server/domain/switches";

beforeEach(async () => {
  await resetDb();
});

const SA = "superadmin@altbank.ng";

async function newStaff(n: number, prefix = "t") {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await db.query("INSERT INTO staff (email, full_name) VALUES ($1,$2) RETURNING id", [`${prefix}${i}@altbank.ng`, `Test Person ${i}`]);
    ids.push(r.rows[0].id);
  }
  return ids;
}
const ctxOf = (staffId: string) => ({ actor: { staffId, email: "x@altbank.ng", name: "x" }, now: new Date(), correlationId: "t", ip: null, userAgent: null });

describe("ARAF Team", () => {
  it("ships the four companions from the supplied artwork, switched off until a Super Admin turns it on", async () => {
    const team = await teamMembers(db);
    expect(team.map((m) => [m.code, m.designation])).toEqual([
      ["tomiwa", "Product & Digital Lead"],
      ["paul", "Product Lead"],
      ["damilola", "Product Manager"],
      ["chioma", "Customer Experience Lead"],
    ]);
    expect(await isEnabled(db, "ARAF_TEAM")).toBe(false);
    expect(await isEnabled(db, "ARAF_SPOTLIGHT")).toBe(false);
  });

  it("assigns new staff evenly, ties at random, and keeps the same companion on every later sign-in", async () => {
    const ids = await newStaff(12);
    for (const id of ids) await ensureCompanion(ctxOf(id));
    const load = (await teamLoad(db)).map((l) => l.staff);
    expect(Math.max(...load) - Math.min(...load)).toBeLessThanOrEqual(1);
    const first = await companionFor(db, ids[0]);
    expect((await ensureCompanion(ctxOf(ids[0])))?.code).toBe(first?.code);
    expect(await audits("COMPANION_ASSIGNED")).toHaveLength(12);
  });

  it("stays balanced when many people sign in at the same moment, and one person signing in twice at once gets one companion", async () => {
    const ids = await newStaff(20, "c");
    await Promise.all([...ids.map((id) => ensureCompanion(ctxOf(id))), ensureCompanion(ctxOf(ids[0])), ensureCompanion(ctxOf(ids[1]))]);
    const load = (await teamLoad(db)).map((l) => l.staff);
    expect(load.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(20);
    const assigned = (await db.query("SELECT count(*)::int AS n FROM companion_assignments WHERE staff_id = ANY($1)", [ids])).rows[0].n;
    expect(assigned).toBe(20);
    const theirs = (await db.query("SELECT member_code, count(*)::int AS n FROM companion_assignments WHERE staff_id = ANY($1) GROUP BY 1", [ids])).rows.map((r) => r.n);
    expect(Math.max(...theirs) - Math.min(...theirs)).toBeLessThanOrEqual(1);
    expect((await db.query("SELECT count(*)::int AS n FROM companion_assignment_history WHERE staff_id = ANY($1)", [[ids[0], ids[1]]])).rows[0].n).toBe(2);
  });

  it("reads nothing about the person: two people with identical load history get whatever the tie-break picks", async () => {
    const [a, b] = await newStaff(2, "p");
    expect((await ensureCompanion(ctxOf(a), () => 0))?.code).toBe("chioma"); // first of the tied, alphabetical
    expect((await ensureCompanion(ctxOf(b), () => 1))?.code).toBe("paul"); // chioma now has one more; tied: damilola, paul, tomiwa
  });

  it("only a Super Admin can reassign, a reason is required, and it is audited and kept in history", async () => {
    const [p] = await newStaff(1, "r");
    const c = await ensureCompanion(ctxOf(p), () => 0);
    expect(c?.code).toBe("chioma");
    await expect(reassignCompanion(await ctxFor("div.head@altbank.ng"), p, "paul", "Moving to Paul")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reassignCompanion(ctxOf(p), p, "paul", "I prefer Paul")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const sa = await ctxFor(SA);
    await expect(reassignCompanion(sa, p, "paul", "")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(reassignCompanion(sa, p, "chioma", "Same one again")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(reassignCompanion(sa, p, "nobody", "Unknown member")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await reassignCompanion(sa, p, "paul", "Requested by the staff member's Unit Head");
    expect((await companionFor(db, p))?.code).toBe("paul");
    expect((await companionFor(db, p))?.method).toBe("SUPER_ADMIN");
    const hist = await companionHistory(sa, p);
    expect(hist.map((h) => [h.from_code, h.to_code, h.method])).toEqual([
      ["chioma", "paul", "SUPER_ADMIN"],
      [null, "chioma", "BALANCED"],
    ]);
    expect((await audits("COMPANION_REASSIGNED"))[0]).toMatchObject({ details: { from: "chioma", to: "paul", staffId: p }, reason: "Requested by the staff member's Unit Head" });
    await expect(companionHistory(ctxOf(p), p)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(db.query("DELETE FROM companion_assignment_history")).rejects.toThrow(/cannot be changed/);
  });

  it("retiring a companion stops new assignments and moves their staff to a balanced replacement on next sign-in", async () => {
    const [p, q] = await newStaff(2, "x");
    await ensureCompanion(ctxOf(p), () => 0); // chioma
    const sa = await ctxFor(SA);
    await expect(updateTeamMember(ctxOf(p), "chioma", { active: false }, "Retire for now")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await updateTeamMember(sa, "chioma", { active: false }, "Artwork being updated");
    expect(await companionFor(db, p)).toBeNull();
    const replaced = await ensureCompanion(ctxOf(p), () => 0);
    expect(replaced?.code).not.toBe("chioma");
    expect(replaced?.method).toBe("REPLACED");
    expect((await ensureCompanion(ctxOf(q)))?.code).not.toBe("chioma");
    for (const code of ["tomiwa", "paul"]) await updateTeamMember(sa, code, { active: false }, "Testing the last one");
    await expect(updateTeamMember(sa, "damilola", { active: false }, "Testing the last one")).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await audits("ARAF_TEAM_MEMBER_UPDATED")).length).toBe(3);
  });

  it("a Super Admin can correct a designation; it is audited", async () => {
    await updateTeamMember(await ctxFor(SA), "paul", { designation: "Product Lead" }, "Confirm designation from the artwork");
    expect((await teamMembers(db)).find((m) => m.code === "paul")?.designation).toBe("Product Lead");
    expect((await audits("ARAF_TEAM_MEMBER_UPDATED"))[0].details.after.designation).toBe("Product Lead");
  });

  it("experience settings and guide progress only ever touch the signed-in person's own rows", async () => {
    const rm = await staffId("rm.bola@altbank.ng");
    const ctx = await ctxFor("rm.bola@altbank.ng");
    expect(await experiencePrefs(db, rm)).toMatchObject({ guidance_mode: "SHOW", welcomed_at: null });
    await recordExperience(db, ctx, { kind: "MODE", mode: "GUIDE" });
    await recordExperience(db, ctx, { kind: "WELCOMED" });
    await expect(recordExperience(db, ctx, { kind: "MODE", mode: "AUTO" as never })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await experiencePrefs(db, rm)).toMatchObject({ guidance_mode: "GUIDE" });
    expect((await experiencePrefs(db, rm)).welcomed_at).toBeTruthy();

    await recordGuide(db, ctx, "rm.first-request", 1, "START");
    await recordGuide(db, ctx, "rm.first-request", 1, "STEP", 3);
    await recordGuide(db, ctx, "rm.first-request", 1, "STEP", 2); // never goes backwards
    await recordGuide(db, ctx, "rm.first-request", 1, "COMPLETE", 5);
    await expect(recordGuide(db, ctx, "../etc", 1, "START")).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await guideProgress(db, rm)).toEqual([expect.objectContaining({ guide_id: "rm.first-request", status: "COMPLETED", last_step: 5 })]);
    expect(await guideProgress(db, await staffId("div.head@altbank.ng"))).toEqual([]);
  });

  it("each companion has a voice a Super Admin can change, with a reason; unknown voices are refused", async () => {
    expect(Object.fromEntries((await teamMembers(db)).map((m) => [m.code, m.voice]))).toEqual({ tomiwa: "SHORTCUTS", paul: "ONE_STEP", damilola: "NOTHING_MISSED", chioma: "CUSTOMER_SIDE" });
    const sa = await ctxFor(SA);
    await updateTeamMember(sa, "paul", { voice: "NOTHING_MISSED" }, "Trying a different voice");
    expect((await teamMembers(db)).find((m) => m.code === "paul")?.voice).toBe("NOTHING_MISSED");
    await expect(updateTeamMember(sa, "paul", { voice: "LOUD" as never }, "Bad voice")).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await audits("ARAF_TEAM_MEMBER_UPDATED"))[0].details).toMatchObject({ before: { voice: "ONE_STEP" }, after: { voice: "NOTHING_MISSED" } });
  });

  it("the roster is Super Admin only, lists active staff with their companion, and searches safely", async () => {
    const [p] = await newStaff(1, "roster");
    await ensureCompanion(ctxOf(p), () => 0);
    await expect(companionRoster(await ctxFor("div.head@altbank.ng"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const sa = await ctxFor(SA);
    const r = await companionRoster(sa, { search: "roster0@" });
    expect(r.total).toBe(1);
    expect(r.rows[0]).toMatchObject({ email: "roster0@altbank.ng", member_code: "chioma", method: "BALANCED" });
    expect((await companionRoster(sa, { search: "%" })).total).toBe(0); // wildcards are literal
    expect((await companionRoster(sa)).total).toBeGreaterThan(1);
  });
});
