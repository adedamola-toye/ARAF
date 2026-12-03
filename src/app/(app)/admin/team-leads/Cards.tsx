"use client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/forms";
import { coverRmAction, removeTeamLeadAction, saveCoverageAction } from "./actions";
import css from "./team-leads.module.css";

type Person = { id: string; name: string; email: string };
const title = (s: string) => (s === "FCT (ABUJA)" ? "FCT (Abuja)" : s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()));

/** Chips you can add and remove; each value is posted as a hidden field. */
function ChipPicker({ name, label, values, onChange, options, placeholder, free }: { name: string; label: string; values: string[]; onChange: (v: string[]) => void; options: string[]; placeholder: string; free?: boolean }) {
  const [text, setText] = useState("");
  const add = (v: string) => {
    const x = v.trim().toUpperCase();
    if (x && !values.includes(x)) onChange([...values, x]);
    setText("");
  };
  const left = options.filter((o) => !values.includes(o));
  const listId = `${name}-${label.replace(/\W/g, "")}-list`;
  return (
    <div>
      <p className={css.label}>{label}</p>
      <div className={css.chips} style={{ marginBottom: 8 }}>
        {values.map((v) => (
          <span key={v} className={`${css.chip} ${css.chipOn}`}>
            {name === "states" ? title(v) : v}
            <button type="button" className={css.chipX} aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              ×
            </button>
            <input type="hidden" name={name} value={v} />
          </span>
        ))}
        {!values.length && <span className="small muted">{name === "teams" ? "All teams in these states" : "None yet"}</span>}
      </div>
      {free ? (
        <div className={css.adder}>
          <input list={listId} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(text); } }} placeholder={placeholder} aria-label={placeholder} />
          <datalist id={listId}>{left.map((o) => <option key={o} value={o} />)}</datalist>
          <button type="button" className="btn btn-sm" onClick={() => add(text)} disabled={!text.trim()}>Add</button>
        </div>
      ) : (
        <div className={css.adder}>
          <select value="" onChange={(e) => add(e.target.value)} aria-label={placeholder}>
            <option value="">{placeholder}</option>
            {left.map((o) => <option key={o} value={o}>{title(o)}</option>)}
          </select>
        </div>
      )}
    </div>
  );
}

function CoverageFields({ states, teams, allStates, knownTeams }: { states: string[]; teams: string[]; allStates: string[]; knownTeams: string[] }) {
  const [st, setSt] = useState(states);
  const [tm, setTm] = useState(teams);
  return (
    <>
      <ChipPicker name="states" label="States" values={st} onChange={setSt} options={allStates} placeholder="+ Add a state" />
      <ChipPicker name="teams" label="Teams (optional)" values={tm} onChange={setTm} options={knownTeams} placeholder="+ Team code" free />
    </>
  );
}

function NewTeamLeadFields({ people, allStates, knownTeams }: { people: Person[]; allStates: string[]; knownTeams: string[] }) {
  const [who, setWho] = useState("");
  const match = people.find((p) => `${p.name} — ${p.email}` === who || p.email.toLowerCase() === who.trim().toLowerCase());
  return (
    <>
      <div>
        <p className={css.label}>Person</p>
        <input list="tl-people" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Type a name or e-mail" aria-label="Person" style={{ width: "100%" }} />
        <datalist id="tl-people">{people.map((p) => <option key={p.id} value={`${p.name} — ${p.email}`} />)}</datalist>
        <input type="hidden" name="staffId" value={match?.id ?? ""} />
        {who && !match && <p className="small muted" style={{ margin: "4px 0 0" }}>Pick someone from the list.</p>}
      </div>
      <CoverageFields states={[]} teams={[]} allStates={allStates} knownTeams={knownTeams} />
      <p className="small muted" style={{ margin: 0 }}>Leave teams empty to cover every Relationship Manager in the chosen states.</p>
      <div className={css.actions}>
        <SubmitButton disabled={!match}>Make Team Lead</SubmitButton>
      </div>
    </>
  );
}

export function NewTeamLeadCard({ people, allStates, knownTeams }: { people: Person[]; allStates: string[]; knownTeams: string[] }) {
  return (
    <section className={`card ${css.card} ${css.newCard}`} aria-labelledby="tl-new">
      <div className={css.head}>
        <h3 id="tl-new">Make someone a Team Lead</h3>
      </div>
      <ActionForm action={saveCoverageAction} resetOnSuccess>
        {(st) => <NewTeamLeadFields key={st.ok ? st.nonce : "new"} people={people} allStates={allStates} knownTeams={knownTeams} />}
      </ActionForm>
    </section>
  );
}

export function TeamLeadCardView({ lead, allStates, knownTeams }: { lead: { staffId: string; name: string; email: string; states: string[]; teams: string[]; rms: { id: string; name: string; state: string | null; team: string | null }[]; openReviews: number }; allStates: string[]; knownTeams: string[] }) {
  const [editing, setEditing] = useState(false);
  return (
    <section className={`card ${css.card}`} aria-label={`Team Lead ${lead.name}`}>
      <div className={css.head}>
        <div style={{ minWidth: 0 }}>
          <h3>{lead.name}</h3>
          <div className="small muted" style={{ overflowWrap: "anywhere" }}>{lead.email}</div>
        </div>
        <span className="badge">{lead.openReviews} open review{lead.openReviews === 1 ? "" : "s"}</span>
      </div>
      {editing ? (
        <ActionForm action={saveCoverageAction}>
          {() => (
            <>
              <input type="hidden" name="staffId" value={lead.staffId} />
              <CoverageFields states={lead.states} teams={lead.teams} allStates={allStates} knownTeams={knownTeams} />
              <div className={css.actions}>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
                <SubmitButton className="btn btn-sm btn-primary">Save</SubmitButton>
              </div>
            </>
          )}
        </ActionForm>
      ) : (
        <>
          <div>
            <p className={css.label}>States</p>
            <div className={css.chips}>
              {lead.states.length ? lead.states.map((s) => <span key={s} className={`${css.chip} ${css.chipOn}`}>{title(s)}</span>) : <span className="badge badge-red">No state</span>}
            </div>
          </div>
          <div>
            <p className={css.label}>Teams</p>
            <div className={css.chips}>
              {lead.teams.length ? lead.teams.map((t) => <span key={t} className={css.chip}>{t}</span>) : <span className={css.chip}>All teams</span>}
            </div>
          </div>
          <div>
            <p className={css.label}>Relationship Managers covered ({lead.rms.length})</p>
            {lead.rms.length ? (
              <ul className={css.rms}>
                {lead.rms.map((r) => (
                  <li key={r.id}>
                    <span>{r.name}</span>
                    <span>{[r.state && title(r.state), r.team].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small muted" style={{ margin: 0 }}>None yet.</p>
            )}
          </div>
          <div className={css.actions}>
            <ActionForm action={removeTeamLeadAction} className="">
              {() => (
                <>
                  <input type="hidden" name="staffId" value={lead.staffId} />
                  <SubmitButton className="btn btn-sm btn-ghost" confirm={`Stop ${lead.name} being a Team Lead? Their open reviews go to another Team Lead in scope, or to the exception queue.`}>Remove</SubmitButton>
                </>
              )}
            </ActionForm>
            <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>Edit coverage</button>
          </div>
        </>
      )}
    </section>
  );
}

export function CoverRmForm({ rmId, leads }: { rmId: string; leads: { staffId: string; name: string }[] }) {
  return (
    <ActionForm action={coverRmAction} className="">
      {() => (
        <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input type="hidden" name="rmId" value={rmId} />
          <select name="leadId" required defaultValue="" aria-label="Team Lead">
            <option value="" disabled>Choose a Team Lead</option>
            {leads.filter((l) => l.staffId !== rmId).map((l) => <option key={l.staffId} value={l.staffId}>{l.name}</option>)}
          </select>
          <SubmitButton className="btn btn-sm btn-primary">Cover</SubmitButton>
        </span>
      )}
    </ActionForm>
  );
}
