import Link from "next/link";
import { requireSuperAdmin } from "../../guard";
import { db } from "@/server/db";
import { greetingUsage, listMessages, listOccasions, messageHistory, previewMessage } from "@/server/domain/greeting-library";
import { teamMembers } from "@/server/domain/araf-team";
import { ROLES, ROLE_LABELS, type Role } from "@/server/domain/roles";
import { CATEGORY_LABEL, GREETING_CATEGORIES, type GreetingCategory } from "@/lib/araf-team/greeting-template";
import { VOICE_LABEL } from "@/lib/araf-team/voices";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { ImportForm, MessageForm, OccasionForm, ToggleForm } from "./Forms";

export const metadata = { title: "Signature Greetings" };

export default async function Greetings({ searchParams }: { searchParams: Promise<{ companion?: string; role?: string }> }) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const [messages, occasions, usage, team] = await Promise.all([listMessages(db), listOccasions(db), greetingUsage(db), teamMembers(db, { activeOnly: true })]);
  const companion = team.find((m) => m.code === sp.companion) ?? team[0];
  const role = (ROLES as readonly string[]).includes(sp.role ?? "") ? (sp.role as Role) : "RM";
  const roles = ROLES.map((r) => ({ code: r, label: ROLE_LABELS[r] ?? r }));
  const histories = new Map(await Promise.all(messages.map(async (m) => [m.code, await messageHistory(db, m.code)] as const)));
  const fits = (m: (typeof messages)[number]) => (!m.roles.length || m.roles.includes(role)) && (!m.voices.length || (companion && m.voices.includes(companion.voice)));
  const active = messages.filter((m) => m.active).length;

  return (
    <>
      <PageHeader
        eyebrow="ARAF Team"
        title="Signature Greetings"
        intro="The approved welcome messages ARAF chooses from when someone signs in. ARAF picks by situation, role and companion, keeps one greeting per session and avoids the last ten each person saw. When nothing suitable is active, ARAF uses its own plain greeting and never invents anything."
      />
      <p className="small">
        <Link href="/admin/araf-team">Back to the ARAF Team</Link>
      </p>

      <section className="card" aria-labelledby="lib-h">
        <div className="card-head">
          <h2 id="lib-h">Library</h2>
          <span className="badge">
            {active} active of {messages.length}
          </span>
        </div>
        <form className="field-row" aria-label="Preview as">
          <div className="field">
            <label htmlFor="pc">Preview with companion</label>
            <select id="pc" name="companion" defaultValue={companion?.code}>
              {team.map((m) => (
                <option key={m.code} value={m.code}>
                  {m.display_name} ({VOICE_LABEL[m.voice]})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pr">and role</label>
            <select id="pr" name="role" defaultValue={role}>
              {roles.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div className="actions">
            <button className="btn">Preview</button>
          </div>
        </form>
        <p className="small muted">Previews use sample values (Michael, 1 returned request, 3 outstanding items, Eid al-Fitr). Staff only ever see their own real values.</p>
        {!messages.length && (
          <p className="alert alert-info" role="status">
            The library is empty. Import the approved collection below. Until then ARAF uses its built-in greetings.
          </p>
        )}
        {GREETING_CATEGORIES.map((cat: GreetingCategory) => {
          const rows = messages.filter((m) => m.category === cat);
          if (!rows.length) return null;
          return (
            <div key={cat} className="subpanel">
              <h3>
                {CATEGORY_LABEL[cat]} <span className="muted small">({rows.length})</span>
              </h3>
              <ul className="plain-list">
                {rows.map((m) => {
                  const pv = companion ? previewMessage(m.content, companion.display_name.split(/\s+/)[0]) : null;
                  return (
                    <li key={m.id} style={{ padding: "10px 0", borderTop: "1px solid var(--line)" }}>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                        <b>{m.code}</b>
                        <span className={`badge ${m.active ? "badge-green" : ""}`}>{m.active ? "Active" : "Off"}</span>
                        <span className="badge">Priority {m.priority}</span>
                        <span className="badge">Version {m.version}</span>
                        {!fits(m) && <span className="badge">Not for this role or companion</span>}
                        <span className="small muted">
                          Shown {m.shown} {m.shown === 1 ? "time" : "times"}
                          {m.last_shown ? `, last ${formatLagos(m.last_shown)}` : ""}
                        </span>
                      </div>
                      <p style={{ margin: "6px 0 0" }}>{m.content}</p>
                      {pv && <p className="small" style={{ margin: "4px 0 0" }}>Preview: “{pv}”</p>}
                      <p className="small muted" style={{ margin: "4px 0 0" }}>
                        {m.roles.length ? `Roles: ${m.roles.map((r) => ROLE_LABELS[r as Role] ?? r).join(", ")}` : "Every role"} ·{" "}
                        {m.voices.length ? `Companions: ${m.voices.map((v) => VOICE_LABEL[v as keyof typeof VOICE_LABEL] ?? v).join(", ")}` : "All companions"}
                        {m.situations.length ? ` · ${m.situations.join(", ")}` : ""}
                      </p>
                      <details>
                        <summary className="small">Turn {m.active ? "off" : "on"}, edit or see history</summary>
                        <ToggleForm code={m.code} active={m.active} />
                        <MessageForm m={{ code: m.code, category: m.category, content: m.content, roles: m.roles, voices: m.voices, situations: m.situations, priority: m.priority, active: m.active }} roles={roles} />
                        <ul className="plain-list small">
                          {(histories.get(m.code) ?? []).map((h) => (
                            <li key={h.version}>
                              Version {h.version} · {formatLagos(h.changed_at)} · {h.actor ?? "system"} · {h.snapshot.active ? "active" : "off"}
                              {h.reason ? ` · ${h.reason}` : ""}
                            </li>
                          ))}
                        </ul>
                      </details>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </section>

      <section className="card" aria-labelledby="imp-h">
        <h2 id="imp-h">Import the approved collection</h2>
        <ImportForm />
      </section>

      <section className="card" aria-labelledby="add-h">
        <h2 id="add-h">Add one message</h2>
        <MessageForm roles={roles} />
      </section>

      <section className="card" aria-labelledby="occ-h">
        <h2 id="occ-h">Special occasions</h2>
        <p className="small muted">
          Enter dates only from approved Islamic calendars and verified local announcements. ARAF does not work out these dates itself or assume anyone&apos;s beliefs. An occasion greeting never hides returned or outstanding work; that always follows it.
        </p>
        {occasions.length ? (
          <ul className="plain-list small">
            {occasions.map((o) => (
              <li key={o.code}>
                <b>{o.name}</b> ({o.code}) · {formatLagos(o.starts_on).split(",")[0]} to {formatLagos(o.ends_on).split(",")[0]} · {o.enabled ? "On" : "Off"} · Confirmed by {o.source}
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">No occasions yet.</p>
        )}
        <details>
          <summary>Add or change an occasion (same code changes it)</summary>
          <OccasionForm />
        </details>
      </section>

      <section className="card" aria-labelledby="use-h">
        <h2 id="use-h">Usage, last 30 days</h2>
        {usage.length ? (
          <ul className="plain-list small">
            {usage.map((u) => (
              <li key={u.category}>
                {CATEGORY_LABEL[u.category as GreetingCategory] ?? u.category}: {u.shown} shown{u.built_in ? `, ${u.built_in} with ARAF's built-in wording` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">No greetings shown yet.</p>
        )}
      </section>
    </>
  );
}
