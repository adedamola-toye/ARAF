import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { teamLeadBoard } from "@/server/domain/team-leads";
import { REGIONS } from "@/server/domain/roles";
import { PageHeader } from "@/components/PageHeader";
import { CoverRmForm, NewTeamLeadCard, TeamLeadCardView } from "./Cards";
import css from "./team-leads.module.css";

export const metadata = { title: "Team Lead coverage" };

const title = (s: string) => (s === "FCT (ABUJA)" ? "FCT (Abuja)" : s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()));

export default async function TeamLeads() {
  await requireSuperAdmin();
  const b = await teamLeadBoard(db);
  const allStates = [...REGIONS];
  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Team Lead coverage"
        intro="Map each Team Lead to the states, and optionally the teams, they cover. A Team Lead with no team covers every Relationship Manager in their states; one named for an RM's exact team is chosen first. Requests waiting for a Team Lead are assigned as soon as someone covers them. Every change is audited."
      />
      <div className={css.stats}>
        <span className="badge">{b.leads.length} Team Lead{b.leads.length === 1 ? "" : "s"}</span>
        <span className={`badge ${b.uncovered.length ? "badge-warn" : "badge-green"}`}>{b.uncovered.length} RM{b.uncovered.length === 1 ? "" : "s"} without a Team Lead</span>
        <span className={`badge ${b.waitingReviews ? "badge-red" : "badge-green"}`}>{b.waitingReviews} request{b.waitingReviews === 1 ? "" : "s"} waiting for a Team Lead</span>
      </div>

      {b.uncovered.length > 0 && (
        <section className="card" style={{ marginBottom: "var(--space-4)" }} aria-labelledby="tl-uncovered">
          <h2 id="tl-uncovered" style={{ marginTop: 0 }}>Relationship Managers with no Team Lead ({b.uncovered.length})</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Their requests wait in the exception queue. Choose a Team Lead to extend that Team Lead&apos;s coverage to the RM&apos;s state.</p>
          <ul className={css.uncovered}>
            {b.uncovered.map((r) => (
              <li key={r.id}>
                <span>
                  <strong>{r.name}</strong> <span className="small muted">{[r.state ? title(r.state) : "No state", r.team ?? "No team"].join(" · ")}</span>
                </span>
                {r.state ? b.leads.length ? <CoverRmForm rmId={r.id} leads={b.leads} /> : <span className="small muted">Make someone a Team Lead first.</span> : <span className="small muted">Set the RM&apos;s state on the Staff page first.</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className={css.grid}>
        <NewTeamLeadCard people={b.people} allStates={allStates} knownTeams={b.knownTeams} />
        {b.leads.map((l) => (
          <TeamLeadCardView key={l.staffId} lead={l} allStates={allStates} knownTeams={b.knownTeams} />
        ))}
      </div>
    </>
  );
}
