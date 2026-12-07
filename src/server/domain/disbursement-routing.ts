/**
 * Super Admin configuration for the two-level disbursement: the central ("middle") disbursement team, the
 * Pre-disbursement Officer assignment rules, and the on/off switch. Every change needs a reason and is audited.
 * Zones come from each officer's own state on their staff profile (South / North); nobody is assumed.
 */
import type { Db } from "../db";
import { db, withTx } from "../db";
import type { Ctx } from "../context";
import { audit } from "../audit";
import { conflict, forbidden, invalid, notFound } from "../errors";
import { holdsRole } from "./access";
import { zoneForRegion } from "./roles";

export const PDO_RULE_KINDS = ["ORIGINATOR", "TEAM", "BUSINESS_UNIT", "PRODUCT", "CENTRAL"] as const;
export type PdoRuleKind = (typeof PDO_RULE_KINDS)[number];
export const PDO_RULE_LABELS: Record<PdoRuleKind, string> = {
  ORIGINATOR: "Originating officer",
  TEAM: "Team",
  BUSINESS_UNIT: "Business unit",
  PRODUCT: "Product",
  CENTRAL: "Central (everything else)",
};

async function asSuperAdmin(ctx: Ctx, reason: string) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  if (!(await holdsRole(db, actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can change disbursement routing.");
  if ((reason ?? "").trim().length < 5) throw invalid("Give a reason (at least 5 characters).", { reason: "Reason required." });
  return actor;
}

export interface OfficerRow {
  id: string;
  full_name: string;
  email: string;
  role: string;
  region: string | null;
  zone: "NORTH" | "SOUTH" | null;
  central: boolean;
  open: number;
}

export async function routingOverview(q: Db) {
  const officers = (
    await q.query<Omit<OfficerRow, "zone">>(
      `SELECT s.id, s.full_name, s.email, ra.role, s.region,
              EXISTS (SELECT 1 FROM disbursement_central_officers c WHERE c.staff_id = s.id) AS central,
              (SELECT count(*)::int FROM tasks t WHERE t.assignee_id = s.id AND t.status = 'OPEN') AS open
         FROM role_assignments ra JOIN staff s ON s.id = ra.staff_id
        WHERE ra.active AND s.status = 'ACTIVE' AND ra.role IN ('DISBURSEMENT_OFFICER_1','DISBURSEMENT_OFFICER_2','PRE_DISBURSEMENT_OFFICER')
        ORDER BY ra.role, s.full_name`,
    )
  ).rows.map((r) => ({ ...r, zone: zoneForRegion(r.region) }));
  const rules = (
    await q.query<{ id: string; kind: PdoRuleKind; value: string | null; staff_id: string; staff_name: string; reason: string; created_at: Date }>(
      `SELECT r.id, r.kind, r.value, r.staff_id, s.full_name AS staff_name, r.reason, r.created_at
         FROM pdo_routing_rules r JOIN staff s ON s.id = r.staff_id WHERE r.active ORDER BY array_position(ARRAY['ORIGINATOR','TEAM','BUSINESS_UNIT','PRODUCT','CENTRAL'], r.kind), r.value, s.full_name`,
    )
  ).rows;
  const settings = (await q.query<{ two_level_enabled: boolean; cutoff: string }>("SELECT two_level_enabled, to_char(cutoff_time, 'HH24:MI') AS cutoff FROM disbursement_settings WHERE id = 1")).rows[0];
  const waiting = Number(
    (await q.query<{ n: string }>("SELECT count(*) AS n FROM tasks WHERE status = 'OPEN' AND assignee_id IS NULL AND stage IN ('DISBURSEMENT_CHECK','INITIAL_DISBURSEMENT_APPROVAL','PDO_REVIEW','FINAL_BOOKING_INITIATION','FINAL_BOOKING_APPROVAL')")).rows[0].n,
  );
  return { officers, rules, settings, waiting };
}

export async function setCentralOfficer(ctx: Ctx, p: { staffId: string; central: boolean; reason: string }) {
  const actor = await asSuperAdmin(ctx, p.reason);
  return withTx(async (tx) => {
    const ok = await tx.query("SELECT 1 FROM role_assignments WHERE staff_id = $1 AND active AND role IN ('DISBURSEMENT_OFFICER_1','DISBURSEMENT_OFFICER_2')", [p.staffId]);
    if (!ok.rowCount) throw invalid("Only an active Disbursement Officer can be on the central team.");
    if (p.central) await tx.query("INSERT INTO disbursement_central_officers (staff_id, reason, added_by, added_at) VALUES ($1,$2,$3,$4) ON CONFLICT (staff_id) DO NOTHING", [p.staffId, p.reason.trim(), actor.staffId, ctx.now]);
    else await tx.query("DELETE FROM disbursement_central_officers WHERE staff_id = $1", [p.staffId]);
    await audit(tx, ctx, { actorRole: "SUPER_ADMIN", action: p.central ? "DISBURSEMENT_CENTRAL_ADDED" : "DISBURSEMENT_CENTRAL_REMOVED", reason: p.reason.trim(), details: { staffId: p.staffId } });
  });
}

export async function addPdoRule(ctx: Ctx, p: { kind: string; value: string; staffId: string; reason: string }) {
  const actor = await asSuperAdmin(ctx, p.reason);
  if (!(PDO_RULE_KINDS as readonly string[]).includes(p.kind)) throw invalid("Choose what the rule matches.", { kind: "Choose a rule type." });
  const value = p.kind === "CENTRAL" ? null : (p.value ?? "").trim();
  if (p.kind !== "CENTRAL" && !value) throw invalid("Enter what the rule matches (officer, team, business unit or product).", { value: "Required." });
  return withTx(async (tx) => {
    const ok = await tx.query("SELECT 1 FROM role_assignments WHERE staff_id = $1 AND active AND role = 'PRE_DISBURSEMENT_OFFICER'", [p.staffId]);
    if (!ok.rowCount) throw invalid("Choose an active Pre-disbursement Officer.", { staffId: "Not a PDO." });
    let v = value;
    if (p.kind === "ORIGINATOR") {
      const s = (await tx.query<{ id: string }>("SELECT id FROM staff WHERE id::text = $1 OR lower(email) = lower($1)", [value])).rows[0];
      if (!s) throw notFound("No staff member with that email.");
      v = s.id;
    }
    const dup = await tx.query("SELECT 1 FROM pdo_routing_rules WHERE active AND kind = $1 AND coalesce(value,'') = coalesce($2,'') AND staff_id = $3", [p.kind, v, p.staffId]);
    if (dup.rowCount) throw conflict("This rule already exists.");
    const r = await tx.query<{ id: string }>("INSERT INTO pdo_routing_rules (kind, value, staff_id, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.kind, v, p.staffId, p.reason.trim(), actor.staffId, ctx.now]);
    await audit(tx, ctx, { actorRole: "SUPER_ADMIN", action: "PDO_RULE_ADDED", reason: p.reason.trim(), details: { ruleId: r.rows[0].id, kind: p.kind, value: v, staffId: p.staffId } });
  });
}

export async function endPdoRule(ctx: Ctx, p: { id: string; reason: string }) {
  const actor = await asSuperAdmin(ctx, p.reason);
  return withTx(async (tx) => {
    const r = await tx.query("UPDATE pdo_routing_rules SET active = false, ended_by = $2, ended_at = $3 WHERE id = $1 AND active RETURNING kind, value, staff_id", [p.id, actor.staffId, ctx.now]);
    if (!r.rowCount) throw notFound("Rule not found or already ended.");
    await audit(tx, ctx, { actorRole: "SUPER_ADMIN", action: "PDO_RULE_ENDED", reason: p.reason.trim(), details: { ruleId: p.id, ...r.rows[0] } });
  });
}

export async function setTwoLevelEnabled(ctx: Ctx, p: { enabled: boolean; reason: string }) {
  await asSuperAdmin(ctx, p.reason);
  return withTx(async (tx) => {
    await tx.query("UPDATE disbursement_settings SET two_level_enabled = $1, updated_by = $2, updated_at = $3 WHERE id = 1", [p.enabled, ctx.actor!.staffId, ctx.now]);
    await audit(tx, ctx, { actorRole: "SUPER_ADMIN", action: "TWO_LEVEL_DISBURSEMENT_SWITCHED", reason: p.reason.trim(), details: { enabled: p.enabled, note: "Applies to requests reaching Disbursement Officer 1 from now on" } });
  });
}
