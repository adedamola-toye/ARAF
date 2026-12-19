import Link from "next/link";
import { requireRole } from "../../../_lib/auth";
import { db } from "@/server/db";
import { distribution } from "@/server/reports/exec-distribution";
import { LINE_LABELS, SALES_LINES, short } from "@/server/reports/exec-report";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import { AddRecipientForm, RemoveRecipientForm, ScheduleSwitch, TargetForm, TestForm, UnitHeadLineForm } from "./Forms";
import css from "./distribution.module.css";

export const metadata = { title: "Report distribution" };

const initials = (email: string) =>
  email
    .split("@")[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((x) => x[0]!.toUpperCase())
    .join("") || "?";
const dateOnly = (d: Date) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" });

export default async function ReportDistribution() {
  await requireRole(["SUPER_ADMIN"]);
  const now = new Date();
  const d = await distribution(db, now);
  const lineOpts = SALES_LINES.map((l) => ({ value: l, label: LINE_LABELS[l] }));
  const lineCount = d.lines.reduce((s, l) => s + l.unitHeads.filter((u) => u.ok).length + l.extra.length, 0);
  const nextYear = d.targets.find((t) => t.totalKobo > 0) ?? d.targets[0];
  const audienceLabel = (a: string) => (a === "EXECUTIVE" ? "Executive Management" : (LINE_LABELS[a as keyof typeof LINE_LABELS] ?? a));
  return (
    <>
      <div className="page-head">
        <div>
          <p className="eyebrow">Reporting</p>
          <h1>Report distribution</h1>
          <p>Who receives the Executive Management Report and the sales-line reports. Only @altbank.ng addresses; every change needs a reason and is kept in the history.</p>
        </div>
        <div className="row">
          <Link className="btn" href="/reports">
            Back to reports
          </Link>
        </div>
      </div>

      <div className={css.tiles}>
        <div className={`${css.tile} ${css.mint}`}>
          <div className={css.k}>Executive Management Report</div>
          <div className={css.v}>{d.executive.length}</div>
          <div className={css.s}>{d.executive.length === 1 ? "recipient" : "recipients"}</div>
        </div>
        <div className={`${css.tile} ${css.sky}`}>
          <div className={css.k}>Sales-line reports</div>
          <div className={css.v}>{lineCount}</div>
          <div className={css.s}>Unit Heads and extra recipients across 4 lines</div>
        </div>
        <div className={`${css.tile} ${css.butter}`}>
          <div className={css.k}>{nextYear.year} disbursement target</div>
          <div className={css.v}>{nextYear.totalKobo ? short(nextYear.totalKobo) : "Not set"}</div>
          <div className={css.s}>{nextYear.totalKobo ? `${short(Math.round(nextYear.totalKobo / 12))} a month` : "Set it per sales line below"}</div>
        </div>
      </div>

      <section className={css.section}>
        <div className={css.head}>
          <div>
            <h2>When reports go out</h2>
            <p>Africa/Lagos time. The daily edition covers the previous business day (Monday&apos;s covers Friday to Sunday).</p>
          </div>
        </div>
        <div className={css.switches}>
          {d.schedules.map((s) => (
            <ScheduleSwitch
              key={s.code}
              kind={s.kind}
              enabled={s.enabled}
              title={s.kind === "DAILY" ? "Daily reports" : "Weekly reports"}
              when={s.kind === "DAILY" ? `Business days at ${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}` : `Fridays at ${s.hour > 12 ? s.hour - 12 : s.hour}:${String(s.minute).padStart(2, "0")} ${s.hour >= 12 ? "pm" : "am"}, Monday 00:00 to then`}
            />
          ))}
        </div>
        <div style={{ marginTop: 14 }}>
          <TestForm audiences={[{ value: "EXECUTIVE", label: "Executive Management Report" }, ...lineOpts.map((l) => ({ value: l.value, label: `${l.label} report` }))]} />
        </div>
      </section>

      <section className={css.section}>
        <div className={css.head}>
          <div>
            <h2>Executive Management Report</h2>
            <p>Bank-wide. Opens &ldquo;Dear Leaders&rdquo; and is signed by the Retail Asset Factory.</p>
          </div>
        </div>
        <div className={css.people}>
          {d.executive.length ? (
            d.executive.map((r) => (
              <div key={r.id} className={css.person}>
                <div className={css.avatar}>{initials(r.email)}</div>
                <div>
                  <div className={css.email}>{r.email}</div>
                  <div className={css.meta}>
                    Added {dateOnly(r.addedAt)}
                    {r.addedBy ? ` by ${r.addedBy}` : ""} · {r.reason}
                  </div>
                </div>
                <RemoveRecipientForm id={r.id} email={r.email} />
              </div>
            ))
          ) : (
            <p className={css.empty}>Nobody receives it yet. Add the first email below.</p>
          )}
        </div>
        <AddRecipientForm report="EXECUTIVE" label="the list" />
      </section>

      <section className={css.section}>
        <div className={css.head}>
          <div>
            <h2>Sales-line reports</h2>
            <p>The same report for one sales line, measured against that line&apos;s target. Sent to the Unit Heads assigned below and any extra emails.</p>
          </div>
        </div>
        <div className={css.lines}>
          {d.lines.map((l) => (
            <div key={l.line} className={css.line}>
              <h3>{l.label}</h3>
              <div className={css.meta}>Unit Heads</div>
              <div className={css.chips}>
                {l.unitHeads.length ? (
                  l.unitHeads.map((u) => (
                    <span key={u.id} className={`${css.chip} ${u.ok ? "" : css.chipOff}`} title={u.ok ? u.email : "Not sent: no longer an active Unit Head, or not an @altbank.ng email"}>
                      {u.name}
                      {u.ok ? "" : " (not sent)"}
                    </span>
                  ))
                ) : (
                  <span className={css.empty}>None assigned</span>
                )}
              </div>
              <div className={css.people}>
                {l.extra.map((r) => (
                  <div key={r.id} className={css.person}>
                    <div className={css.avatar}>{initials(r.email)}</div>
                    <div>
                      <div className={css.email}>{r.email}</div>
                      <div className={css.meta}>
                        Added {dateOnly(r.addedAt)} · {r.reason}
                      </div>
                    </div>
                    <RemoveRecipientForm id={r.id} email={r.email} />
                  </div>
                ))}
              </div>
              <AddRecipientForm report="REGIONAL" line={l.line} label={l.label} compact />
            </div>
          ))}
        </div>
      </section>

      <section className={css.section}>
        <div className={css.head}>
          <div>
            <h2>Unit Heads</h2>
            <p>Choose the sales-line report each Unit Head receives. A Unit Head gets one line&apos;s report.</p>
          </div>
        </div>
        {d.unitHeads.length ? (
          <table className={css.table}>
            <thead>
              <tr>
                <th>Unit Head</th>
                <th>Report</th>
              </tr>
            </thead>
            <tbody>
              {d.unitHeads.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div className={css.email}>{u.name}</div>
                    <div className={css.meta}>
                      {u.email}
                      {/@altbank\.ng$/i.test(u.email.trim()) ? "" : <span className={css.warn}> · not an @altbank.ng email</span>}
                    </div>
                  </td>
                  <td>
                    <UnitHeadLineForm staffId={u.id} name={u.name} current={u.line} lines={lineOpts} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className={css.empty}>No active Unit Head is profiled yet.</p>
        )}
      </section>

      <section className={css.section}>
        <div className={css.head}>
          <div>
            <h2>Targets</h2>
            <p>Annual disbursement (risk asset) target per sales line. A month&apos;s target is one twelfth. Changes keep the previous value in the history.</p>
          </div>
        </div>
        {d.targets.filter((t, i) => t.totalKobo > 0 || i === d.targets.length - 1).map((t) => (
          <table key={t.year} className={css.table} style={{ marginBottom: 14 }}>
            <thead>
              <tr>
                <th>{t.year}</th>
                <th className={css.num}>Annual</th>
                <th className={`${css.num} ${css.hideSm}`}>Monthly</th>
                <th className={css.hideSm}>Set</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {t.rows.map((r) => (
                <tr key={r.line}>
                  <td>{r.label}</td>
                  <td className={css.num}>{r.annualKobo ? formatKobo(r.annualKobo) : "—"}</td>
                  <td className={`${css.num} ${css.hideSm}`}>{r.annualKobo ? short(Math.round(r.annualKobo / 12)) : "—"}</td>
                  <td className={`${css.meta} ${css.hideSm}`} title={r.reason ?? undefined}>
                    {r.setAt ? `Set ${dateOnly(r.setAt)}` : "Not set"}
                  </td>
                  <td className={css.num}>
                    <TargetForm line={r.line} label={r.label} year={t.year} current={r.annualKobo ? short(r.annualKobo) : ""} />
                  </td>
                </tr>
              ))}
              <tr className={css.total}>
                <td>Total</td>
                <td className={css.num}>{t.totalKobo ? formatKobo(t.totalKobo) : "—"}</td>
                <td className={`${css.num} ${css.hideSm}`}>{t.totalKobo ? short(Math.round(t.totalKobo / 12)) : "—"}</td>
                <td className={css.hideSm} />
                <td />
              </tr>
            </tbody>
          </table>
        ))}
      </section>

      <section className={css.section}>
        <div className={css.head}>
          <div>
            <h2>History</h2>
            <p>Recently sent reports and removed recipients.</p>
          </div>
        </div>
        <table className={css.table}>
          <thead>
            <tr>
              <th>Sent</th>
              <th>Report</th>
              <th className={css.num}>Recipients</th>
            </tr>
          </thead>
          <tbody>
            {d.recent.length ? (
              d.recent.map((r) => (
                <tr key={`${r.code}-${r.periodKey}-${r.audience}`}>
                  <td>{formatLagos(r.at)}</td>
                  <td>
                    {audienceLabel(r.audience)} · {r.code === "EXEC_DAILY_REPORT" ? "daily" : "weekly"} ({r.periodKey.slice(1)})
                  </td>
                  <td className={css.num}>{r.recipients}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={3} className={css.empty}>
                  Nothing sent yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {d.removed.length ? (
          <table className={css.table} style={{ marginTop: 14 }}>
            <thead>
              <tr>
                <th>Removed</th>
                <th>Email</th>
                <th className={css.hideSm}>Reason</th>
              </tr>
            </thead>
            <tbody>
              {d.removed.map((r, i) => (
                <tr key={i}>
                  <td>
                    {dateOnly(r.removedAt)}
                    {r.removedBy ? ` · ${r.removedBy}` : ""}
                  </td>
                  <td>
                    {r.email}
                    <div className={css.meta}>{r.report === "EXECUTIVE" ? "Executive Management Report" : `${audienceLabel(r.line ?? "")} report`}</div>
                  </td>
                  <td className={css.hideSm}>{r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </>
  );
}
