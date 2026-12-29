import Link from "next/link";
import { Siren, BookUser, Percent, CalendarClock, FileText, History, Mail, Route, ShieldAlert, Users, UsersRound } from "lucide-react";
import { requireSuperAdmin } from "./guard";
import { db } from "@/server/db";
import { insuranceDeskQueue, insuranceSettings } from "@/server/domain/insurance";
import { PageHeader } from "@/components/PageHeader";
import { formatLagos } from "@/server/time";

export const metadata = { title: "Administration" };

const GROUPS = ["People and access", "Routing and rules", "Monitoring and delivery"] as const;

/** Audit details as short "key: value" pairs instead of raw JSON (identifiers shortened). */
function readable(d: unknown): string {
  if (!d || typeof d !== "object") return "";
  const val = (v: unknown): string =>
    v === null || v === undefined ? "—" : Array.isArray(v) ? v.map(val).join(", ") || "none" : typeof v === "object" ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k} ${val(x)}`).join(", ") : /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(v)) ? String(v).slice(0, 8) : String(v);
  return Object.entries(d as Record<string, unknown>).map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()}: ${val(v)}`).join(" · ").slice(0, 220);
}

export default async function AdminHome() {
  await requireSuperAdmin();
  const n = async (sql: string) => Number((await db.query(sql)).rows[0].n);
  const [staff, exceptions, dead, members, incidents, tlWaiting] = await Promise.all([
    n("SELECT count(*) AS n FROM staff WHERE status = 'ACTIVE'"),
    n("SELECT count(*) AS n FROM tasks WHERE status = 'OPEN' AND assignee_id IS NULL"),
    n("SELECT count(*) AS n FROM notification_outbox WHERE status IN ('FAILED','DEAD')"),
    n("SELECT count(*) AS n FROM recipient_group_members"),
    n("SELECT count(*) AS n FROM incidents WHERE status IN ('DETECTED','INVESTIGATING')"),
    n("SELECT count(*) AS n FROM tasks WHERE status = 'OPEN' AND stage = 'TEAM_LEAD_REVIEW' AND assignee_id IS NULL"),
  ]);
  const tpl = (await db.query("SELECT name, version, production_approved FROM offer_templates WHERE status = 'ACTIVE'")).rows[0];
  const ins = await insuranceSettings(db);
  const insWaiting = ins?.enabled ? (await insuranceDeskQueue(db)).length : 0;
  const recent = (
    await db.query(
      `SELECT e.occurred_at, e.action, e.actor_email, e.details FROM audit_events e
        WHERE e.action IN ('DIRECTORY_IMPORTED','STAFF_PROVISIONED','ROLE_GRANTED','ROLE_REVOKED','STAFF_STATUS_CHANGED','GROUP_MEMBER_ADDED','GROUP_MEMBER_REMOVED','TEMPLATE_CREATED','TEMPLATE_ACTIVATED','TEMPLATE_APPROVED','PRICING_SETTINGS_CHANGED','SCHEDULE_UPDATED','TASK_REASSIGNED','TEAM_LEAD_COVERAGE_CHANGED')
        ORDER BY e.id DESC LIMIT 12`,
    )
  ).rows;
  const cards = [
    { group: "People and access", href: "/admin/staff", icon: Users, title: "Users & roles", body: `${staff} active staff. Provision verified @altbank.ng staff and assign roles, states and positions.` },
    { group: "People and access", href: "/admin/team-leads", icon: UsersRound, title: "Team Lead coverage", body: tlWaiting ? `${tlWaiting} request(s) waiting for a Team Lead. Map Team Leads to states and teams.` : "Map Team Leads to states and teams." },
    { group: "People and access", href: "/admin/directory", icon: BookUser, title: "Bank directory", body: "Upload the bank's staff list (Excel or CSV). Provisioning and recipients are checked against it." },
    { group: "Routing and rules", href: "/admin/exceptions", icon: Route, title: "Routing exceptions", body: exceptions ? `${exceptions} stage(s) need an eligible assignee.` : "No unassigned stages. Hand over assigned tasks here." },
    { group: "People and access", href: "/admin/groups", icon: UsersRound, title: "Closure recipients", body: `${members} approved Legal and Shariah Compliance recipient(s).` },
    { group: "Routing and rules", href: "/admin/templates", icon: FileText, title: "Offer templates", body: tpl ? `Active: ${tpl.name} v${tpl.version}${tpl.production_approved ? " (bank-approved)" : " (not bank-approved)"}.` : "No active template." },
    { group: "Routing and rules", href: "/admin/pricing", icon: Percent, title: "Pricing settings", body: "Flat markup rates by tenor band and the maximum tenor (≤ 6 months), with change history." },
    { group: "Routing and rules", href: "/admin/insurance", icon: ShieldAlert, title: "Insurance settings", body: ins?.enabled ? `On · ${ins.total_bp / 100}% of the approved amount${insWaiting ? ` · ${insWaiting} request(s) waiting on the Insurance desk` : " · nothing waiting on the Insurance desk"}.` : "The Takaful insurance instruction is switched off." },
    { group: "Monitoring and delivery", href: "/admin/schedules", icon: CalendarClock, title: "Scheduled emails", body: "Weekly initiator digest and monthly leads summary." },
    { group: "Monitoring and delivery", href: "/admin/automation", icon: Siren, title: "Automation monitoring", body: "ARAF Autopilot: automated tasks, failures and recovery, facilities that need a person, integration health." },
    { group: "Monitoring and delivery", href: "/admin/incidents", icon: Siren, title: "Incidents", body: incidents ? `${incidents} active incident(s) affecting users.` : "No active incidents." },
    { group: "Monitoring and delivery", href: "/admin/outbox", icon: Mail, title: "Email delivery", body: dead ? `${dead} message(s) failed or awaiting retry.` : "All recent messages delivered or queued." },
    { group: "Monitoring and delivery", href: "/admin/audit", icon: History, title: "Audit trail", body: "System-wide, per-request and per-customer audit with IP and device." },
  ];
  return (
    <>
      <PageHeader eyebrow="Administration" title="Overview" intro="Admin status does not grant approval powers. Workflow roles and case assignment govern approvals." />
      {GROUPS.map((g) => (
        <section key={g} aria-label={g} style={{ marginBottom: 24 }}>
          <h2 className="group-title">{g}</h2>
          <div className="grid-3">
            {cards
              .filter((c) => c.group === g)
              .map((c) => (
                <Link key={c.href} href={c.href} className="card" style={{ textDecoration: "none", color: "inherit", margin: 0 }}>
                  <h3 style={{ display: "flex", gap: 8, alignItems: "center", margin: "0 0 6px" }}>
                    <c.icon className="icon" aria-hidden="true" />
                    {c.title}
                  </h3>
                  <p className="small muted" style={{ margin: 0 }}>
                    {c.body}
                  </p>
                </Link>
              ))}
          </div>
        </section>
      ))}
      <div className="card">
        <h2>Recent administrative changes</h2>
        <div className="table-wrap">
          <table className="data responsive">
            <thead>
              <tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr>
            </thead>
            <tbody>
              {recent.length === 0 && <tr><td colSpan={4} className="empty">No changes yet.</td></tr>}
              {recent.map((r, i) => (
                <tr key={i}>
                  <td className="small nowrap" data-label="When">{formatLagos(r.occurred_at)}</td>
                  <td className="small" data-label="Who">{r.actor_email}</td>
                  <td className="small mono" data-label="What">{r.action}</td>
                  <td className="small" data-label="Details" style={{ wordBreak: "break-word" }}>{readable(r.details)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
