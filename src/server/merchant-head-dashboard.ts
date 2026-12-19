import type { Db } from "./db";
import { holdsRole } from "./domain/access";
import { supervision } from "./domain/org";
import { ROLE_LABELS, type Role } from "./domain/roles";
import { ACTION_LABELS, STAGE_LABELS, type Stage, type TaskAction } from "./domain/stages";
import { forbidden } from "./errors";
import { dateBound } from "./performance-report";
import { addDaysToDateString, fromLagos } from "./time";

export const MERCHANT_HEAD_DASHBOARD_ROLES: readonly Role[] = ["MERCHANT_OFFICER_HEAD"];

const POSITIVE_ACTIONS = new Set(["ENDORSE", "APPROVE", "PROCEED", "RECOMMEND"]);
const REJECT_ACTIONS = new Set(["REJECT"]);
const RETURN_ACTIONS = new Set(["RETURN", "REQUEST_INITIATOR", "SEND_FOR_CORRECTION"]);
const APPROVAL_ROUTE_STAGES = new Set(["DRAFT", "BUSINESS_ENDORSEMENT", "MO_HEAD_REVIEW", "CX_CREDIT_REVIEW", "INITIATOR_CORRECTION", "FIRST_CREDIT_REVIEW", "CREDIT_CORRECTION", "SECOND_CREDIT_REVIEW", "UNIT_HEAD_REVIEW", "DIVISIONAL_HEAD_REVIEW", "OSS_REVIEW", "TEAM_LEAD_REVIEW", "HRS_REVIEW", "HEAD_OF_UNIT_APPROVAL", "AMOUNT_CONFIRMATION"]);
const POST_APPROVAL = new Set(["OFFER_PREPARATION", "CO3_PACK_REVIEW", "DISBURSEMENT_CHECK", "DISBURSEMENT_CORRECTION", "DISBURSEMENT_BOOKING", "PAYMENT_RECONCILIATION", "COMPLETION", "FULFILMENT", "VENDOR_CONFIRMATION", "COMPLETED", "CLOSED"]);
const COMPLETED_STAGES = new Set(["COMPLETED", "CLOSED"]);
const CLOSED_WITHOUT_DECISION_STAGES = new Set(["WITHDRAWN", "EXPIRED"]);

export interface MerchantHeadDashboardFilter {
  from?: string | null;
  to?: string | null;
}

export interface MerchantHeadMember {
  id: string;
  name: string;
  email: string;
  role: "MERCHANT_OFFICER" | "MERCHANT_OFFICER_LEAD";
  roleLabel: string;
  isLead: boolean;
  leadId: string | null;
  leadName: string | null;
}

export interface MerchantHeadRequest {
  id: string;
  ref: string;
  customerName: string | null;
  product: string;
  workflow: string;
  officerId: string;
  officerName: string;
  officerEmail: string;
  officerRole: string;
  officerRoleLabel: string;
  stage: string;
  stageLabel: string;
  status: string;
  requestedKobo: number;
  submittedAt: Date;
  approved: boolean;
  declined: boolean;
  pending: boolean;
  disbursed: boolean;
  disbursedKobo: number;
}

export interface MerchantLeadDecision {
  id: string;
  applicationId: string;
  ref: string;
  customerName: string | null;
  product: string;
  requestedKobo: number;
  leadId: string;
  leadName: string;
  leadEmail: string;
  action: string;
  actionLabel: string;
  outcome: "APPROVED" | "REJECTED";
  reason: string | null;
  decidedAt: Date;
  currentStage: string;
  currentStageLabel: string;
  currentStatus: string;
}

export interface MerchantMemberActivity {
  id: string;
  name: string;
  email: string;
  role: string;
  roleLabel: string;
  isLead: boolean;
  submitted: number;
  submittedKobo: number;
  actions: number;
  approvals: number;
  rejections: number;
  returns: number;
  lastActivityAt: Date | null;
}

export interface MerchantActivityItem {
  id: string;
  kind: "SUBMISSION" | "DECISION";
  at: Date;
  memberId: string;
  memberName: string;
  memberEmail: string;
  memberRole: string;
  memberRoleLabel: string;
  action: string;
  actionLabel: string;
  outcome: "APPROVED" | "REJECTED" | "RETURNED" | null;
  applicationId: string;
  ref: string;
  customerName: string | null;
  product: string;
  requestedKobo: number;
  stage: string;
  stageLabel: string;
  reason: string | null;
}

export interface MerchantHeadDashboardData {
  from: string | null;
  to: string | null;
  head: { id: string; name: string };
  team: MerchantHeadMember[];
  summary: {
    teamMembers: number;
    leads: number;
    officers: number;
    submitted: number;
    requestedKobo: number;
    inProgress: number;
    approved: number;
    rejected: number;
    rejectedKobo: number;
    disbursed: number;
    disbursedKobo: number;
    merchantOfficerSubmitted: number;
    merchantOfficerRequestedKobo: number;
    leadSubmitted: number;
    leadApproved: number;
    leadApprovedKobo: number;
    leadRejected: number;
    leadRejectedKobo: number;
  };
  requests: MerchantHeadRequest[];
  leadDecisions: MerchantLeadDecision[];
  memberActivity: MerchantMemberActivity[];
  recentActivity: MerchantActivityItem[];
}

interface MemberRow {
  id: string;
  name: string;
  email: string;
  role: "MERCHANT_OFFICER" | "MERCHANT_OFFICER_LEAD";
  lead_id: string | null;
  lead_name: string | null;
}

interface RequestRow {
  id: string;
  ref: string;
  customer_name: string | null;
  product: string;
  product_code: string | null;
  workflow: string;
  initiator_id: string;
  officer_name: string;
  officer_email: string;
  initiator_role: string;
  stage: string;
  status: string;
  requested_kobo: string;
  submitted_at: Date;
  disbursed_kobo: string | null;
  approved_decision: boolean;
}

interface DecisionRow {
  id: string;
  application_id: string;
  ref: string;
  customer_name: string | null;
  product: string;
  requested_kobo: string;
  actor_id: string;
  actor_name: string;
  actor_email: string;
  actor_role: string;
  action: string;
  stage: string;
  reason: string | null;
  created_at: Date;
  current_stage: string;
  current_status: string;
}

function bounds(f: MerchantHeadDashboardFilter) {
  const from = dateBound(f.from);
  const to = dateBound(f.to);
  const start = from ? fromLagos(...(from.split("-").map(Number) as [number, number, number])) : null;
  const end = to ? fromLagos(...(addDaysToDateString(to, 1).split("-").map(Number) as [number, number, number])) : null;
  return { from, to, start, end };
}

export async function merchantHeadDashboardAccess(q: Db, staffId: string): Promise<boolean> {
  return holdsRole(q, staffId, "MERCHANT_OFFICER_HEAD");
}

export async function requireMerchantHeadDashboardAccess(q: Db, staffId: string): Promise<void> {
  if (!(await merchantHeadDashboardAccess(q, staffId))) throw forbidden("The Merchant Head dashboard is available to Merchant Officer Heads.");
}

export async function merchantHeadDashboard(q: Db, staffId: string, filter: MerchantHeadDashboardFilter = {}): Promise<MerchantHeadDashboardData> {
  await requireMerchantHeadDashboardAccess(q, staffId);
  const { from, to, start, end } = bounds(filter);
  const head = (await q.query<{ id: string; name: string }>("SELECT id, full_name AS name FROM staff WHERE id = $1", [staffId])).rows[0];
  if (!head) throw forbidden("The Merchant Head dashboard is available to Merchant Officer Heads.");

  const sv = await supervision(q, staffId);
  const memberRows = (
    await q.query<MemberRow>(
      `SELECT DISTINCT ON (s.id) s.id, s.full_name AS name, s.email, ra.role,
              ol.manager_id AS lead_id, ls.full_name AS lead_name
         FROM staff s
         JOIN role_assignments ra ON ra.staff_id = s.id AND ra.active AND ra.role IN ('MERCHANT_OFFICER','MERCHANT_OFFICER_LEAD')
         LEFT JOIN org_links ol ON ol.staff_id = s.id AND ol.relation = 'MO_LEAD'
         LEFT JOIN staff ls ON ls.id = ol.manager_id
        WHERE s.status = 'ACTIVE' AND s.id = ANY($1::uuid[]) AND s.id <> $2
        ORDER BY s.id, CASE ra.role WHEN 'MERCHANT_OFFICER_LEAD' THEN 0 ELSE 1 END, ra.granted_at`,
      [sv.staffIds, staffId],
    )
  ).rows;

  const team: MerchantHeadMember[] = memberRows
    .map((r) => ({
      id: r.id,
      name: r.name,
      email: r.email,
      role: r.role,
      roleLabel: ROLE_LABELS[r.role as Role] ?? r.role,
      isLead: r.role === "MERCHANT_OFFICER_LEAD",
      leadId: r.lead_id,
      leadName: r.lead_name,
    }))
    .sort((a, b) => Number(b.isLead) - Number(a.isLead) || a.name.localeCompare(b.name));
  const memberIds = team.map((m) => m.id);
  const memberById = new Map(team.map((m) => [m.id, m]));
  const leadIds = new Set(team.filter((m) => m.isLead).map((m) => m.id));

  let requestRows: RequestRow[] = [];
  let decisionRows: DecisionRow[] = [];
  if (memberIds.length) {
    const params: unknown[] = [memberIds];
    const requestDate: string[] = [];
    const decisionDate: string[] = [];
    if (start) {
      params.push(start);
      requestDate.push(`AND a.submitted_at >= $${params.length}`);
      decisionDate.push(`AND d.created_at >= $${params.length}`);
    }
    if (end) {
      params.push(end);
      requestDate.push(`AND a.submitted_at < $${params.length}`);
      decisionDate.push(`AND d.created_at < $${params.length}`);
    }

    requestRows = (
      await q.query<RequestRow>(
        `SELECT a.id, a.ref, a.customer_name, coalesce(a.product_label, a.product_code, '—') AS product, a.product_code, a.workflow,
                a.initiator_id, i.full_name AS officer_name, i.email AS officer_email, a.initiator_role,
                a.stage, a.status, coalesce(a.requested_amount_kobo, 0)::text AS requested_kobo, a.submitted_at,
                (SELECT ds.amount_kobo::text FROM disbursements ds WHERE ds.application_id = a.id ORDER BY ds.recorded_at DESC LIMIT 1) AS disbursed_kobo,
                EXISTS (SELECT 1 FROM decisions d WHERE d.application_id = a.id AND d.invalidated_at IS NULL
                          AND d.action IN ('APPROVE','PROCEED') AND d.stage IN ('UNIT_HEAD_REVIEW','DIVISIONAL_HEAD_REVIEW')) AS approved_decision
           FROM applications a
           JOIN staff i ON i.id = a.initiator_id
          WHERE a.initiator_id = ANY($1::uuid[]) AND a.submitted_at IS NOT NULL AND a.stage <> 'DRAFT'
            ${requestDate.join(" ")}
          ORDER BY a.submitted_at DESC, a.ref`,
        params,
      )
    ).rows;

    decisionRows = (
      await q.query<DecisionRow>(
        `SELECT d.id, d.application_id, a.ref, a.customer_name, coalesce(a.product_label, a.product_code, '—') AS product,
                coalesce(a.requested_amount_kobo, 0)::text AS requested_kobo,
                d.actor_id, s.full_name AS actor_name, s.email AS actor_email, d.actor_role,
                d.action, d.stage, d.reason, d.created_at, a.stage AS current_stage, a.status AS current_status
           FROM decisions d
           JOIN applications a ON a.id = d.application_id
           JOIN staff s ON s.id = d.actor_id
          WHERE d.actor_id = ANY($1::uuid[]) AND a.initiator_id = ANY($1::uuid[]) AND d.invalidated_at IS NULL
            ${decisionDate.join(" ")}
          ORDER BY d.created_at DESC, d.seq DESC`,
        params,
      )
    ).rows;
  }

  const roleLabel = (role: string) => ROLE_LABELS[role as Role] ?? role;
  const requests: MerchantHeadRequest[] = requestRows.map((r) => {
    const approved = POST_APPROVAL.has(r.stage) || (r.approved_decision && !(r.product_code && APPROVAL_ROUTE_STAGES.has(r.stage)));
    const declined = r.stage === "REJECTED" || r.status === "REJECTED";
    const completed = COMPLETED_STAGES.has(r.stage);
    const pending = !completed && !declined && !CLOSED_WITHOUT_DECISION_STAGES.has(r.stage);
    return {
      id: r.id,
      ref: r.ref,
      customerName: r.customer_name,
      product: r.product,
      workflow: r.workflow,
      officerId: r.initiator_id,
      officerName: r.officer_name,
      officerEmail: r.officer_email,
      officerRole: r.initiator_role,
      officerRoleLabel: roleLabel(r.initiator_role),
      stage: r.stage,
      stageLabel: STAGE_LABELS[r.stage as Stage] ?? r.stage,
      status: r.status,
      requestedKobo: Number(r.requested_kobo),
      submittedAt: new Date(r.submitted_at),
      approved,
      declined,
      pending,
      disbursed: r.disbursed_kobo !== null,
      disbursedKobo: r.disbursed_kobo === null ? 0 : Number(r.disbursed_kobo),
    };
  });

  const actionLabel = (action: string) => ACTION_LABELS[action as TaskAction] ?? action.replace(/_/g, " ").toLowerCase();
  const outcomeOf = (action: string): "APPROVED" | "REJECTED" | "RETURNED" | null =>
    POSITIVE_ACTIONS.has(action) ? "APPROVED" : REJECT_ACTIONS.has(action) ? "REJECTED" : RETURN_ACTIONS.has(action) ? "RETURNED" : null;

  const decisions = decisionRows.map((d) => {
    const member = memberById.get(d.actor_id);
    const outcome = outcomeOf(d.action);
    return {
      id: d.id,
      applicationId: d.application_id,
      ref: d.ref,
      customerName: d.customer_name,
      product: d.product,
      requestedKobo: Number(d.requested_kobo),
      memberId: d.actor_id,
      memberName: member?.name ?? d.actor_name,
      memberEmail: member?.email ?? d.actor_email,
      memberRole: member?.role ?? d.actor_role,
      memberRoleLabel: member?.roleLabel ?? roleLabel(d.actor_role),
      action: d.action,
      actionLabel: actionLabel(d.action),
      outcome,
      stage: d.stage,
      stageLabel: STAGE_LABELS[d.stage as Stage] ?? d.stage,
      reason: d.reason,
      decidedAt: new Date(d.created_at),
      currentStage: d.current_stage,
      currentStageLabel: STAGE_LABELS[d.current_stage as Stage] ?? d.current_stage,
      currentStatus: d.current_status,
    };
  });

  const leadDecisions: MerchantLeadDecision[] = decisions
    .filter((d) => leadIds.has(d.memberId) && d.stage === "BUSINESS_ENDORSEMENT" && (d.outcome === "APPROVED" || d.outcome === "REJECTED"))
    .map((d) => ({
      id: d.id,
      applicationId: d.applicationId,
      ref: d.ref,
      customerName: d.customerName,
      product: d.product,
      requestedKobo: d.requestedKobo,
      leadId: d.memberId,
      leadName: d.memberName,
      leadEmail: d.memberEmail,
      action: d.action,
      actionLabel: d.actionLabel,
      outcome: d.outcome as "APPROVED" | "REJECTED",
      reason: d.reason,
      decidedAt: d.decidedAt,
      currentStage: d.currentStage,
      currentStageLabel: d.currentStageLabel,
      currentStatus: d.currentStatus,
    }));

  const memberActivity: MerchantMemberActivity[] = team.map((m) => {
    const mine = requests.filter((r) => r.officerId === m.id);
    const decs = decisions.filter((d) => d.memberId === m.id);
    const times = [...mine.map((r) => r.submittedAt), ...decs.map((d) => d.decidedAt)].filter((d) => !Number.isNaN(d.getTime()));
    return {
      id: m.id,
      name: m.name,
      email: m.email,
      role: m.role,
      roleLabel: m.roleLabel,
      isLead: m.isLead,
      submitted: mine.length,
      submittedKobo: mine.reduce((s, r) => s + r.requestedKobo, 0),
      actions: decs.length,
      approvals: decs.filter((d) => d.outcome === "APPROVED").length,
      rejections: decs.filter((d) => d.outcome === "REJECTED").length,
      returns: decs.filter((d) => d.outcome === "RETURNED").length,
      lastActivityAt: times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null,
    };
  });

  const recentActivity: MerchantActivityItem[] = [
    ...requests.map((r) => ({
      id: `submission-${r.id}`,
      kind: "SUBMISSION" as const,
      at: r.submittedAt,
      memberId: r.officerId,
      memberName: r.officerName,
      memberEmail: r.officerEmail,
      memberRole: r.officerRole,
      memberRoleLabel: r.officerRoleLabel,
      action: "SUBMIT",
      actionLabel: "Submitted request",
      outcome: null,
      applicationId: r.id,
      ref: r.ref,
      customerName: r.customerName,
      product: r.product,
      requestedKobo: r.requestedKobo,
      stage: r.stage,
      stageLabel: r.stageLabel,
      reason: null,
    })),
    ...decisions.map((d) => ({
      id: `decision-${d.id}`,
      kind: "DECISION" as const,
      at: d.decidedAt,
      memberId: d.memberId,
      memberName: d.memberName,
      memberEmail: d.memberEmail,
      memberRole: d.memberRole,
      memberRoleLabel: d.memberRoleLabel,
      action: d.action,
      actionLabel: d.actionLabel,
      outcome: d.outcome,
      applicationId: d.applicationId,
      ref: d.ref,
      customerName: d.customerName,
      product: d.product,
      requestedKobo: d.requestedKobo,
      stage: d.stage,
      stageLabel: d.stageLabel,
      reason: d.reason,
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime() || a.ref.localeCompare(b.ref))
    .slice(0, 100);

  const sum = (xs: { kobo: number }[]) => xs.reduce((s, x) => s + x.kobo, 0);
  const officerRequests = requests.filter((r) => r.officerRole === "MERCHANT_OFFICER");
  const leadRequests = requests.filter((r) => r.officerRole === "MERCHANT_OFFICER_LEAD");
  const leadApproved = leadDecisions.filter((d) => d.outcome === "APPROVED");
  const leadRejected = leadDecisions.filter((d) => d.outcome === "REJECTED");

  return {
    from,
    to,
    head,
    team,
    summary: {
      teamMembers: team.length,
      leads: team.filter((m) => m.isLead).length,
      officers: team.filter((m) => !m.isLead).length,
      submitted: requests.length,
      requestedKobo: sum(requests.map((r) => ({ kobo: r.requestedKobo }))),
      inProgress: requests.filter((r) => r.pending).length,
      approved: requests.filter((r) => r.approved).length,
      rejected: requests.filter((r) => r.declined).length,
      rejectedKobo: sum(requests.filter((r) => r.declined).map((r) => ({ kobo: r.requestedKobo }))),
      disbursed: requests.filter((r) => r.disbursed).length,
      disbursedKobo: sum(requests.filter((r) => r.disbursed).map((r) => ({ kobo: r.disbursedKobo }))),
      merchantOfficerSubmitted: officerRequests.length,
      merchantOfficerRequestedKobo: sum(officerRequests.map((r) => ({ kobo: r.requestedKobo }))),
      leadSubmitted: leadRequests.length,
      leadApproved: leadApproved.length,
      leadApprovedKobo: sum(leadApproved.map((d) => ({ kobo: d.requestedKobo }))),
      leadRejected: leadRejected.length,
      leadRejectedKobo: sum(leadRejected.map((d) => ({ kobo: d.requestedKobo }))),
    },
    requests,
    leadDecisions,
    memberActivity,
    recentActivity,
  };
}
