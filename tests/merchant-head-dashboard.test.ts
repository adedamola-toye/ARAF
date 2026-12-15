import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { act, createSubmittedCase } from "@/server/demo/scenario";
import { merchantHeadDashboard } from "@/server/merchant-head-dashboard";

const N = (n: number) => n * 100;
const HEAD = "mo.head@altbank.ng";
const LEAD = "mo.lead@altbank.ng";
const OFFICER = "mo.chi@altbank.ng";
const ENDORSE = { reason: "Reviewed the merchant, documents and amount; endorsed." };

const sid = async (email: string) => (await db.query("SELECT id FROM staff WHERE email = $1", [email])).rows[0].id as string;

async function staff(email: string, name: string, role: string) {
  const id = (await db.query("INSERT INTO staff (email, full_name) VALUES ($1,$2) RETURNING id", [email, name])).rows[0].id as string;
  await db.query("INSERT INTO role_assignments (staff_id, role) VALUES ($1,$2)", [id, role]);
  return id;
}

beforeEach(resetDb);

describe("Merchant Head dashboard", () => {
  it("shows the team's submitted requests, Merchant Lead approvals and rejections, and team member activity", async () => {
    const approved = await createSubmittedCase({ initiator: "MERCHANT_OFFICER", amountKobo: N(1_000_000) });
    const rejected = await createSubmittedCase({ initiator: "MERCHANT_OFFICER", amountKobo: N(2_000_000) });
    await act(approved, "ENDORSE", ENDORSE);
    await act(rejected, "REJECT", { reason: "Not eligible for this facility." });

    const headId = await sid(HEAD);
    const d = await merchantHeadDashboard(db, headId);

    expect(d.team.map((m) => m.email).sort()).toEqual([LEAD, OFFICER].sort());
    expect(d.summary).toMatchObject({
      teamMembers: 2,
      leads: 1,
      officers: 1,
      submitted: 2,
      requestedKobo: N(3_000_000),
      merchantOfficerSubmitted: 2,
      leadSubmitted: 0,
      leadApproved: 1,
      leadRejected: 1,
      rejected: 1,
    });
    expect(d.requests.map((r) => r.id).sort()).toEqual([approved, rejected].sort());
    expect(d.requests.find((r) => r.id === rejected)).toMatchObject({ declined: true, officerRole: "MERCHANT_OFFICER" });

    expect(d.leadDecisions).toHaveLength(2);
    expect(d.leadDecisions.map((x) => x.outcome).sort()).toEqual(["APPROVED", "REJECTED"]);
    expect(d.leadDecisions.every((x) => x.leadName === "Kemi Ajayi")).toBe(true);

    const lead = d.memberActivity.find((m) => m.email === LEAD)!;
    expect(lead).toMatchObject({ isLead: true, submitted: 0, actions: 2, approvals: 1, rejections: 1 });
    const officer = d.memberActivity.find((m) => m.email === OFFICER)!;
    expect(officer).toMatchObject({ isLead: false, submitted: 2, submittedKobo: N(3_000_000), actions: 0 });
    expect(officer.lastActivityAt).toBeTruthy();

    expect(d.recentActivity.some((a) => a.kind === "SUBMISSION" && a.memberEmail === OFFICER)).toBe(true);
    expect(d.recentActivity.some((a) => a.kind === "DECISION" && a.action === "ENDORSE" && a.outcome === "APPROVED")).toBe(true);
    expect(d.recentActivity.some((a) => a.kind === "DECISION" && a.action === "REJECT" && a.outcome === "REJECTED")).toBe(true);
  });

  it("keeps another Head's team and requests out of scope, and refuses non-Heads", async () => {
    const headId = await sid(HEAD);
    const otherHead = await staff("other.head@altbank.ng", "Other Head", "MERCHANT_OFFICER_HEAD");
    const otherLead = await staff("other.lead@altbank.ng", "Other Lead", "MERCHANT_OFFICER_LEAD");
    const otherOfficer = await staff("other.officer@altbank.ng", "Other Officer", "MERCHANT_OFFICER");
    await db.query(
      "INSERT INTO org_links (staff_id, relation, manager_id, reason) VALUES ($1,'MO_HEAD',$2,'test line'), ($3,'MO_LEAD',$1,'test line')",
      [otherLead, otherHead, otherOfficer],
    );
    const id = await createSubmittedCase({ initiator: "MERCHANT_OFFICER", amountKobo: N(1_000_000) });
    await db.query("UPDATE applications SET initiator_id = $2 WHERE id = $1", [id, otherOfficer]);

    const own = await merchantHeadDashboard(db, headId);
    expect(own.requests.map((r) => r.id)).not.toContain(id);
    expect(own.team.map((m) => m.email)).not.toContain("other.officer@altbank.ng");
    expect(own.team.map((m) => m.email)).not.toContain("other.lead@altbank.ng");

    const theirs = await merchantHeadDashboard(db, otherHead);
    expect(theirs.requests.map((r) => r.id)).toEqual([id]);
    expect(theirs.team.map((m) => m.email).sort()).toEqual(["other.lead@altbank.ng", "other.officer@altbank.ng"].sort());

    await expect(merchantHeadDashboard(db, await sid(LEAD))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(merchantHeadDashboard(db, await sid(OFFICER))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("still shows the Merchant Officer line when individual officer-to-Lead reporting lines are missing", async () => {
    const id = await createSubmittedCase({ initiator: "MERCHANT_OFFICER", amountKobo: N(1_000_000) });
    await db.query("DELETE FROM org_links WHERE relation = 'MO_LEAD' AND staff_id = $1", [await sid(OFFICER)]);
    const headId = await sid(HEAD);
    const d = await merchantHeadDashboard(db, headId);
    expect(d.team.map((m) => m.email)).toContain(OFFICER);
    expect(d.requests.map((r) => r.id)).toContain(id);
    const { caseAccess } = await import("@/server/domain/access");
    expect((await caseAccess(db, headId, id)).canView).toBe(true);
  });
});
