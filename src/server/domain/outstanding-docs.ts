/**
 * Outstanding documentation report: requests at offer-pack or disbursement stage with what the initiator still
 * owes (missing required closing documents, invoice confirmation, customer pack not returned), grouped by the
 * team the initiator works in (team, Team Lead, Unit Head).
 *
 * Scope: Super Admin, Divisional Head, Executive View and bank-wide Reporting Admin see everything; a state
 * Reporting Admin sees their states; everyone else sees requests they initiated or supervise (Team Lead, Unit
 * Head, or any reporting line in org_links). The Unit Head is the one who approved at that stage, else the routed or reporting-line Unit Head.
 */
import ExcelJS from "exceljs";
import type { Db } from "../db";
import { koboToNairaString } from "../money";
import { formatLagos } from "../time";
import { activeRoles } from "./access";
import { missingRequired } from "./closing-checklist";
import { invoiceConfirmationBlocker } from "./invoice-confirmation";
import { STAGE_LABELS, type Stage } from "./stages";

export const DOC_STAGES = ["OFFER_PREPARATION", "CO3_PACK_REVIEW", "DISBURSEMENT_CHECK", "DISBURSEMENT_CORRECTION", "DISBURSEMENT_BOOKING"] as const;

export type OutstandingScope = { all: true; regions: string[] | null } | { all: false; staffId: string };

export async function outstandingScope(q: Db, staffId: string): Promise<OutstandingScope> {
  const roles = await activeRoles(q, staffId);
  if (roles.some((r) => ["SUPER_ADMIN", "DIVISIONAL_HEAD", "EXECUTIVE_VIEW"].includes(r.role))) return { all: true, regions: null };
  const rep = roles.filter((r) => r.role === "REPORTING_ADMIN");
  if (rep.length) return { all: true, regions: rep.some((r) => !r.region) ? null : rep.map((r) => r.region!) };
  return { all: false, staffId };
}

export interface OutstandingRow {
  id: string;
  ref: string;
  customer: string;
  product: string;
  amountKobo: number;
  stage: Stage;
  stageLabel: string;
  since: Date | null;
  daysWaiting: number;
  initiatorId: string;
  initiator: string;
  team: string;
  teamLead: string | null;
  unitHead: string | null;
  region: string | null;
  outstanding: string[];
  customerPack: "RETURNED" | "OPENED" | "SENT" | null;
}

export interface OutstandingTeam {
  key: string;
  team: string;
  teamLead: string | null;
  unitHead: string | null;
  requests: number;
  outstandingItems: number;
  initiators: { id: string; name: string; requests: number; items: number }[];
}

export interface OutstandingReport {
  rows: OutstandingRow[];
  teams: OutstandingTeam[];
  totals: { requests: number; withOutstanding: number; ready: number; items: number; overThreeDays: number };
}

export async function outstandingDocsReport(q: Db, scope: OutstandingScope, now: Date): Promise<OutstandingReport> {
  const params: unknown[] = [[...DOC_STAGES]];
  let where = "a.status = 'IN_PROGRESS' AND a.stage = ANY($1)";
  if (scope.all && scope.regions) {
    params.push(scope.regions);
    where += ` AND a.region = ANY($${params.length})`;
  } else if (!scope.all) {
    params.push(scope.staffId);
    const me = `$${params.length}`;
    where += ` AND (a.initiator_id = ${me} OR a.team_lead_id = ${me} OR a.routing_unit_head_id = ${me}
               OR EXISTS (SELECT 1 FROM decisions d WHERE d.application_id = a.id AND d.actor_id = ${me} AND d.stage IN ('TEAM_LEAD_REVIEW','UNIT_HEAD_REVIEW','HEAD_OF_UNIT_APPROVAL') AND d.invalidated_at IS NULL)
               OR EXISTS (SELECT 1 FROM org_links l WHERE l.staff_id = a.initiator_id AND l.manager_id = ${me}))`;
  }
  const apps = (
    await q.query<{
      id: string; ref: string; workflow: string; product_code: string | null; customer_profile: string | null; product_label: string | null;
      customer_name: string | null; amount_kobo: string | null; stage: Stage; region: string | null; initiator_id: string; initiator: string;
      team: string | null; team_lead: string | null; unit_head: string | null; since: Date | null;
      pack_submitted: Date | null; pack_opened: Date | null; pack_sent: Date | null;
    }>(
      `SELECT a.id, a.ref, a.workflow, a.product_code, a.customer_profile, a.product_label, a.region, a.stage, a.initiator_id,
              a.customer_name, a.requested_amount_kobo::text AS amount_kobo,
              i.full_name AS initiator,
              COALESCE(a.team, (SELECT ra.team FROM role_assignments ra WHERE ra.staff_id = a.initiator_id AND ra.active AND ra.team IS NOT NULL LIMIT 1)) AS team,
              tl.full_name AS team_lead,
              uh.full_name AS unit_head,
              (SELECT min(t.entered_at) FROM tasks t WHERE t.application_id = a.id AND t.status = 'OPEN') AS since,
              cl.submitted_at AS pack_submitted, cl.first_opened_at AS pack_opened, cl.created_at AS pack_sent
         FROM applications a
         JOIN staff i ON i.id = a.initiator_id
         LEFT JOIN staff tl ON tl.id = a.team_lead_id
         LEFT JOIN LATERAL (SELECT u.id, u.full_name FROM staff u WHERE u.id = COALESCE(
             (SELECT d.actor_id FROM decisions d WHERE d.application_id = a.id AND d.stage = 'UNIT_HEAD_REVIEW' AND d.invalidated_at IS NULL ORDER BY d.created_at DESC LIMIT 1),
             a.routing_unit_head_id,
             (SELECT d.actor_id FROM decisions d WHERE d.application_id = a.id AND d.stage = 'HEAD_OF_UNIT_APPROVAL' AND d.invalidated_at IS NULL ORDER BY d.created_at DESC LIMIT 1),
             (SELECT l.manager_id FROM org_links l WHERE l.staff_id = a.initiator_id AND l.relation = 'UNIT_HEAD'))) uh ON true
         LEFT JOIN LATERAL (SELECT submitted_at, first_opened_at, created_at FROM customer_pack_links WHERE application_id = a.id AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1) cl ON true
        WHERE ${where}
        ORDER BY a.updated_at`,
      params,
    )
  ).rows;

  const rows: OutstandingRow[] = [];
  for (const a of apps) {
    const outstanding = [...(await missingRequired(q, a))];
    const ic = await invoiceConfirmationBlocker(q, a.id);
    if (ic) outstanding.push(ic.startsWith("The Invoice") ? "Corrected invoice (returned by the Invoice Confirmation Officer)" : "Invoice confirmation");
    const since = a.since ?? null;
    rows.push({
      id: a.id,
      ref: a.ref,
      customer: a.customer_name ?? "—",
      product: a.product_label ?? (a.workflow === "RETAIL" ? (a.product_code ?? "Retail") : "WakeelBoost"),
      amountKobo: Number(a.amount_kobo ?? 0),
      stage: a.stage,
      stageLabel: STAGE_LABELS[a.stage] ?? a.stage,
      since,
      daysWaiting: since ? Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 86_400_000)) : 0,
      initiatorId: a.initiator_id,
      initiator: a.initiator,
      team: a.team ? a.team.toUpperCase() : "No team recorded",
      teamLead: a.team_lead,
      unitHead: a.unit_head,
      region: a.region,
      outstanding,
      customerPack: a.pack_submitted ? "RETURNED" : a.pack_opened ? "OPENED" : a.pack_sent ? "SENT" : null,
    });
  }
  // Most items first, then longest waiting.
  rows.sort((x, y) => y.outstanding.length - x.outstanding.length || y.daysWaiting - x.daysWaiting);

  const byTeam = new Map<string, OutstandingTeam>();
  for (const r of rows) {
    const key = `${r.team}|${r.teamLead ?? ""}|${r.unitHead ?? ""}`;
    const t = byTeam.get(key) ?? { key, team: r.team, teamLead: r.teamLead, unitHead: r.unitHead, requests: 0, outstandingItems: 0, initiators: [] };
    t.requests += 1;
    t.outstandingItems += r.outstanding.length;
    const p = t.initiators.find((x) => x.id === r.initiatorId) ?? (t.initiators[t.initiators.push({ id: r.initiatorId, name: r.initiator, requests: 0, items: 0 }) - 1]);
    p.requests += 1;
    p.items += r.outstanding.length;
    byTeam.set(key, t);
  }
  const teams = [...byTeam.values()].sort((x, y) => y.outstandingItems - x.outstandingItems || x.team.localeCompare(y.team));
  for (const t of teams) t.initiators.sort((x, y) => y.items - x.items || x.name.localeCompare(y.name));

  const withOutstanding = rows.filter((r) => r.outstanding.length > 0);
  return {
    rows,
    teams,
    totals: {
      requests: rows.length,
      withOutstanding: withOutstanding.length,
      ready: rows.length - withOutstanding.length,
      items: rows.reduce((s, r) => s + r.outstanding.length, 0),
      overThreeDays: withOutstanding.filter((r) => r.daysWaiting > 3).length,
    },
  };
}

/** Excel workbook for sharing: Summary, By team (one row per initiator) and Requests (one row per request). */
export async function outstandingDocsXlsx(r: OutstandingReport, now: Date, scopeLabel: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "AltBank Retail Asset Factory";
  wb.created = now;
  const head = (ws: ExcelJS.Worksheet, cols: [string, number][]) => {
    ws.columns = cols.map(([header, width]) => ({ header, width }));
    const h = ws.getRow(1);
    h.font = { bold: true, color: { argb: "FF111111" } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFD23F" } };
    h.alignment = { vertical: "middle", wrapText: true };
    h.height = 22;
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };

  const s = wb.addWorksheet("Summary");
  s.columns = [{ width: 34 }, { width: 18 }];
  s.addRow(["Outstanding documents report"]).font = { bold: true, size: 14 };
  s.addRow(["Generated", formatLagos(now)]);
  s.addRow(["Scope", scopeLabel]);
  s.addRow([]);
  const t = r.totals;
  for (const [k, v] of [
    ["Requests at offer pack or disbursement", t.requests],
    ["With documents outstanding", t.withOutstanding],
    ["Items outstanding", t.items],
    ["Waiting over 3 days", t.overThreeDays],
    ["Ready, nothing outstanding", t.ready],
  ] as [string, number][]) s.addRow([k, v]);

  const tm = wb.addWorksheet("By team");
  head(tm, [["Team", 22], ["Team Lead", 24], ["Unit Head", 24], ["Initiator", 26], ["Requests", 11], ["Items outstanding", 12]]);
  for (const team of r.teams) {
    for (const p of team.initiators) tm.addRow([team.team, team.teamLead ?? "", team.unitHead ?? "", p.name, p.requests, p.items]);
    const sub = tm.addRow([`${team.team} total`, "", "", "", team.requests, team.outstandingItems]);
    sub.font = { bold: true };
    sub.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F2F2" } };
  }
  tm.autoFilter = { from: "A1", to: "F1" };

  const rq = wb.addWorksheet("Requests");
  head(rq, [["Reference", 20], ["Customer", 28], ["Product", 18], ["Amount (NGN)", 16], ["Stage", 24], ["Days waiting", 10], ["Initiator", 24], ["Team", 18], ["Team Lead", 22], ["Unit Head", 22], ["State", 12], ["Items", 8], ["Outstanding", 60], ["Customer pack", 18]]);
  const PACK_TXT: Record<string, string> = { RETURNED: "Returned online", OPENED: "Opened, not submitted", SENT: "Sent, not opened" };
  for (const x of r.rows) {
    const row = rq.addRow([x.ref, x.customer, x.product, Number(koboToNairaString(x.amountKobo)), x.stageLabel, x.daysWaiting, x.initiator, x.team, x.teamLead ?? "", x.unitHead ?? "", x.region ?? "", x.outstanding.length, x.outstanding.join("\n") || "Nothing outstanding", x.customerPack ? PACK_TXT[x.customerPack] : ""]);
    row.alignment = { vertical: "top", wrapText: true };
    row.getCell(4).numFmt = "#,##0.00";
    if (x.outstanding.length && x.daysWaiting > 3) row.getCell(6).font = { bold: true, color: { argb: "FFC0392B" } };
  }
  rq.autoFilter = { from: "A1", to: "N1" };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
