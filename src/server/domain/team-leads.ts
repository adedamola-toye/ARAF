/**
 * Team Lead coverage board (Super Admin): who leads which states and teams, which Relationship Managers each
 * covers, and which RMs have no Team Lead (their requests would wait in the exception queue).
 * Matching mirrors routing: same state (or its legacy zone), and the RM's team is one of the Team Lead's teams,
 * or the Team Lead covers every team in those states.
 */
import type { Db } from "../db";
import { regionScopeValues } from "./roles";

const key = (t: string | null | undefined) => (t ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export interface TeamLeadCard {
  staffId: string;
  name: string;
  email: string;
  states: string[];
  teams: string[];
  rms: { id: string; name: string; state: string | null; team: string | null }[];
  openReviews: number;
}
export interface UncoveredRm {
  id: string;
  name: string;
  state: string | null;
  team: string | null;
}

export interface TeamLeadBoard {
  leads: TeamLeadCard[];
  uncovered: UncoveredRm[];
  knownTeams: string[];
  people: { id: string; name: string; email: string }[];
  waitingReviews: number;
}

function covers(lead: { states: string[]; teams: string[] }, rm: { state: string | null; team: string | null }) {
  if (!rm.state) return false;
  const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const scope = regionScopeValues(rm.state).map(norm);
  if (!lead.states.some((s) => scope.includes(norm(s)))) return false;
  if (!lead.teams.length || !rm.team) return true;
  return lead.teams.some((t) => key(t) === key(rm.team));
}

export async function teamLeadBoard(q: Db): Promise<TeamLeadBoard> {
  const [leadRows, rmRows, people, waiting, open] = await Promise.all([
    q.query<{ staff_id: string; name: string; email: string; region: string | null; regions: string[] | null; team: string | null; teams: string[] }>(
      `SELECT ra.staff_id, s.full_name AS name, s.email, ra.region, ra.regions, ra.team, ra.teams
         FROM role_assignments ra JOIN staff s ON s.id = ra.staff_id
        WHERE ra.active AND ra.role = 'TEAM_LEAD' AND s.status = 'ACTIVE' ORDER BY s.full_name`,
    ),
    q.query<{ id: string; name: string; state: string | null; team: string | null }>(
      `SELECT s.id, s.full_name AS name, coalesce(ra.region, s.region) AS state, ra.team
         FROM role_assignments ra JOIN staff s ON s.id = ra.staff_id
        WHERE ra.active AND ra.role = 'RM' AND s.status = 'ACTIVE' ORDER BY s.full_name`,
    ),
    q.query<{ id: string; name: string; email: string }>("SELECT id, full_name AS name, email FROM staff WHERE status = 'ACTIVE' ORDER BY full_name"),
    q.query<{ n: string }>("SELECT count(*) AS n FROM tasks WHERE status = 'OPEN' AND stage = 'TEAM_LEAD_REVIEW' AND assignee_id IS NULL"),
    q.query<{ assignee_id: string; n: string }>("SELECT assignee_id, count(*) AS n FROM tasks WHERE status = 'OPEN' AND stage = 'TEAM_LEAD_REVIEW' AND assignee_id IS NOT NULL GROUP BY assignee_id"),
  ]);
  const openBy = new Map(open.rows.map((r) => [r.assignee_id, Number(r.n)]));
  const leads: TeamLeadCard[] = leadRows.rows.map((r) => ({
    staffId: r.staff_id,
    name: r.name,
    email: r.email,
    states: r.regions?.length ? r.regions : r.region ? [r.region] : [],
    teams: r.teams?.length ? r.teams : r.team ? [r.team] : [],
    rms: [],
    openReviews: openBy.get(r.staff_id) ?? 0,
  }));
  const uncovered: UncoveredRm[] = [];
  for (const rm of rmRows.rows) {
    const mine = leads.filter((l) => l.staffId !== rm.id && covers(l, rm));
    // Routing prefers a Team Lead named for the RM's exact team over a state-wide one.
    const specific = mine.filter((l) => l.teams.length > 0);
    const by = specific.length ? specific : mine;
    if (!by.length) uncovered.push(rm);
    for (const l of by) l.rms.push(rm);
  }
  const knownTeams = [...new Set([...rmRows.rows.map((r) => r.team), ...leads.flatMap((l) => l.teams)].filter((t): t is string => !!t).map((t) => t.toUpperCase()))].sort();
  return { leads, uncovered, knownTeams, people: people.rows, waitingReviews: Number(waiting.rows[0]?.n ?? 0) };
}
