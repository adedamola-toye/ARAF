/**
 * Booking attribution (ARAF 2.0, Phase 0).
 *
 * Core Banking booking needs the originator's DAO Code, Branch Code and official email on every facility. The
 * originator enters the DAO Code and Branch Code at the start of each request (business decision, 28 Nov 2026);
 * both are pre-filled with the values they used on their previous request and can be corrected while the request
 * is a draft. Codes are text: leading zeros are kept exactly as typed.
 *
 * Each financing request keeps a snapshot of its originator's attribution (applications.originator). It is taken
 * when the draft is created, refreshed while the request is a draft, and frozen at submission, so reassignment
 * never alters who originated a facility or how it is booked.
 */
import type { Db, Tx } from "../db";
import type { Ctx } from "../context";
import { gate, invalid } from "../errors";
import { DAO_CODE_MESSAGE, normaliseDaoCode } from "@/lib/dao";
import { BRANCH_CODE_MESSAGE, normaliseBranchCode } from "@/lib/branch";

export { normaliseBranchCode };

export interface StaffAttribution {
  name: string;
  email: string;
  /** Values this person entered on their most recent request, offered as starting values only. */
  lastDaoCode: string | null;
  lastBranchCode: string | null;
}

export async function staffAttribution(q: Db, staffId: string): Promise<StaffAttribution> {
  const s = (await q.query<{ full_name: string; email: string }>("SELECT full_name, email FROM staff WHERE id = $1", [staffId])).rows[0];
  const last = (
    await q.query<{ dao: string | null; branch: string | null }>(
      `SELECT COALESCE(a.originator->>'daoCode', v.data->>'daoCode') AS dao, COALESCE(a.originator->>'branchCode', v.data->>'branchCode') AS branch
         FROM applications a
         LEFT JOIN LATERAL (SELECT data FROM application_versions WHERE application_id = a.id ORDER BY version_no DESC LIMIT 1) v ON true
        WHERE a.initiator_id = $1 ORDER BY a.created_at DESC LIMIT 1`,
      [staffId],
    )
  ).rows[0];
  return { name: s?.full_name ?? "", email: s?.email ?? "", lastDaoCode: normaliseDaoCode(last?.dao) ?? null, lastBranchCode: normaliseBranchCode(last?.branch) ?? null };
}

export interface OriginatorSnapshot {
  name: string;
  email: string;
  daoCode: string;
  branchCode: string | null;
  region: string | null;
  businessUnit: string | null;
  capturedAt: string;
}

/**
 * The originator's booking attribution from the codes they entered. The DAO Code is required from the start; the
 * Branch Code is required at submission (drafts started before it was asked for can add it on the draft).
 */
export async function resolveOriginator(q: Db, ctx: Ctx, p: { staffId: string; typedDao?: string | null; typedBranch?: string | null; region: string | null; businessUnit: string | null }): Promise<OriginatorSnapshot> {
  const a = await staffAttribution(q, p.staffId);
  const daoCode = normaliseDaoCode(p.typedDao);
  if (!daoCode) throw invalid(DAO_CODE_MESSAGE, { daoCode: DAO_CODE_MESSAGE });
  const raw = String(p.typedBranch ?? "").trim();
  const branchCode = raw ? normaliseBranchCode(raw) : null;
  if (raw && !branchCode) throw invalid(BRANCH_CODE_MESSAGE, { branchCode: BRANCH_CODE_MESSAGE });
  return { name: a.name, email: a.email, daoCode, branchCode, region: p.region, businessUnit: p.businessUnit, capturedAt: ctx.now.toISOString() };
}

/** At submission: take both codes as they stand on the draft, require the Branch Code, and freeze the snapshot. */
export async function freezeOriginator(tx: Tx, ctx: Ctx, app: { id: string; initiator_id: string; region: string | null; business_unit: string | null; originator: OriginatorSnapshot | null }, typed: { dao: string | null; branch: string | null }) {
  const prev = app.originator;
  const snap = await resolveOriginator(tx, ctx, { staffId: app.initiator_id, typedDao: typed.dao ?? prev?.daoCode ?? null, typedBranch: typed.branch ?? prev?.branchCode ?? null, region: app.region, businessUnit: app.business_unit });
  if (!snap.branchCode) throw gate("Enter the Branch Code on the request before you submit. It is needed to book the facility.");
  await tx.query("UPDATE applications SET originator = $2 WHERE id = $1", [app.id, JSON.stringify(snap)]);
  app.originator = snap;
  return snap;
}
