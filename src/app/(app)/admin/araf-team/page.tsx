/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { requireSuperAdmin } from "../guard";
import { requireUser } from "../../../_lib/auth";
import { db } from "@/server/db";
import { companionRoster, teamLoad, teamMembers } from "@/server/domain/araf-team";
import { isEnabled } from "@/server/domain/switches";
import { VOICE_LABEL } from "@/lib/araf-team/voices";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { MemberForm, ReassignForm } from "./Forms";
import s from "./team.module.css";

export const metadata = { title: "ARAF Team" };
const PAGE = 50;
const METHOD: Record<string, string> = { BALANCED: "Balanced", REPLACED: "Balanced (replacement)", SUPER_ADMIN: "Super Admin" };

export default async function ArafTeamAdmin({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  await requireSuperAdmin();
  const { ctx } = await requireUser();
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const [members, load, on, roster] = await Promise.all([
    teamMembers(db),
    teamLoad(db),
    isEnabled(db, "ARAF_TEAM"),
    companionRoster(ctx, { search: sp.q, limit: PAGE, offset: (page - 1) * PAGE }),
  ]);
  const count = new Map(load.map((l) => [l.code, l.staff]));
  const total = load.reduce((n, l) => n + l.staff, 0);
  const nameOf = new Map(members.map((m) => [m.code, m.display_name]));
  const options = members.filter((m) => m.active).map((m) => ({ code: m.code, name: m.display_name }));
  const pages = Math.max(1, Math.ceil(roster.total / PAGE));
  const href = (p: number) => `/admin/araf-team?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), page: String(p) })}`;

  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="ARAF Team"
        intro={`Everyone who uses ARAF has one companion. ${total} ${total === 1 ? "person has" : "people have"} one so far; people get theirs the first time they sign in while the ARAF Team is switched on.`}
      />
      <p className="small">
        <Link href="/admin/araf-team/greetings">Signature Greetings: the welcome message library, special occasions and usage</Link>
      </p>
      {!on && (
        <p className="alert alert-info" role="status">
          The ARAF Team is switched off, so nobody sees a companion yet. Turn it on under <Link href="/admin/feature-controls">Feature controls</Link>.
        </p>
      )}
      <div className={s.tiles}>
        {members.map((m) => (
          <section key={m.code} className={`${s.tile} ${m.active ? "" : s.off}`} aria-labelledby={`t-${m.code}`}>
            <img src={m.avatar_path} alt="" className={s.av} />
            <h2 id={`t-${m.code}`} className={s.nm}>
              {m.display_name}
            </h2>
            <p className={s.ds}>{m.designation}</p>
            <p className={s.n}>{count.get(m.code) ?? 0}</p>
            <p className={s.nl}>people</p>
            <p className={s.tags}>
              <span className="badge">{VOICE_LABEL[m.voice]}</span>
              <span className={`badge ${m.active && m.accepts_new ? "badge-green" : ""}`}>{!m.active ? "Retired" : m.accepts_new ? "Taking new people" : "Not taking new people"}</span>
            </p>
            <details className={s.edit}>
              <summary>Change</summary>
              <MemberForm code={m.code} designation={m.designation} voice={m.voice} active={m.active} acceptsNew={m.accepts_new} />
            </details>
          </section>
        ))}
      </div>
      <p className={s.rule}>
        <b>How people are shared out:</b> each new person goes to the companion with the fewest people; ties are picked at random. Nothing about the person (role,
        department, seniority, gender, religion or ethnicity) is used. Only a Super Admin can move someone, with a reason, and every move is recorded.
      </p>

      <section className="card" aria-labelledby="roster-h">
        <div className="card-head">
          <h2 id="roster-h">People and their companion</h2>
          <form className={s.search} role="search">
            <label htmlFor="q" className="sr-only">
              Find a person
            </label>
            <input id="q" name="q" defaultValue={sp.q ?? ""} placeholder="Name or email" />
            <button className="btn">Find</button>
          </form>
        </div>
        {roster.rows.length ? (
          <ul className={s.roster}>
            {roster.rows.map((r) => (
              <li key={r.staff_id}>
                <div>
                  <b>{r.full_name}</b>
                  <span>{r.email}</span>
                </div>
                <div className={s.who}>{r.member_code ? nameOf.get(r.member_code) : <span className="muted">Not yet (first sign-in)</span>}</div>
                <div className={s.how}>{r.method ? `${METHOD[r.method] ?? r.method} · ${formatLagos(r.assigned_at!)}` : ""}</div>
                <details>
                  <summary className="btn btn-sm">Reassign</summary>
                  <ReassignForm staffId={r.staff_id} current={r.member_code} options={options} />
                </details>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Nobody matches that search.</p>
        )}
        {pages > 1 && (
          <nav className={s.pager} aria-label="Pages">
            {page > 1 && <Link href={href(page - 1)}>Previous</Link>}
            <span>
              Page {page} of {pages}
            </span>
            {page < pages && <Link href={href(page + 1)}>Next</Link>}
          </nav>
        )}
      </section>
    </>
  );
}
