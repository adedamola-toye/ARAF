import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "../../_lib/auth";
import { db } from "@/server/db";
import { walletDay, walletMonth, walletMonthsAvailable } from "@/server/domain/wallet";
import { formatKobo } from "@/server/money";
import { formatLagos, lagosDate, isValidDateString } from "@/server/time";
import { STAGE_LABELS, type Stage } from "@/server/domain/stages";
import { PageHeader } from "@/components/PageHeader";
import { Avatar, HeroBalance, StatTile, Steps } from "@/components/ui/Tiles";
import { CalendarDays, ChevronRight, Divide, PiggyBank, Plus, Wallet } from "lucide-react";
import { auditOutsideTx } from "@/server/audit";

export const metadata = { title: "Requested Today" };

export default async function WalletPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { roles, session, ctx } = await requireUser();
  if (!roles.includes("RM")) redirect("/forbidden");
  const sp = await searchParams;
  const today = lagosDate(new Date());
  const day = sp.day && isValidDateString(sp.day) && sp.day <= today ? sp.day : today;
  // Scope: always the signed-in RM's own ledger rows.
  const d = await walletDay(db, session.staffId, day);
  const todayTotals = day === today ? d : await walletDay(db, session.staffId, today);
  const showMonth = sp.view === "month";
  const months = showMonth ? await walletMonthsAvailable(db, session.staffId) : [];
  const currentMonth = today.slice(0, 7);
  const month = sp.month && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : currentMonth;
  const m = showMonth ? await walletMonth(db, session.staffId, month) : null;
  // This month at a glance (always shown beside today's balance).
  const thisMonth = m && month === currentMonth ? m : await walletMonth(db, session.staffId, currentMonth);
  const avgToday = todayTotals.count ? (BigInt(todayTotals.totalKobo) / BigInt(todayTotals.count)).toString() : "0";
  const maxDay = m ? m.days.reduce((x, d) => (BigInt(d.totalKobo) > x ? BigInt(d.totalKobo) : x), 0n) : 0n;
  await auditOutsideTx(ctx, { action: "WALLET_VIEWED", details: { day, month: showMonth ? month : null } });
  return (
    <>
      <PageHeader eyebrow="Relationship Manager" title="Requested financing" intro="Each submitted application counts once, on the Lagos date it was first submitted, at the amount submitted. Corrections, resubmissions and retries never add to it." />

      <div className="hero-grid">
        <HeroBalance
          labelId="wallet-title"
          icon={<Wallet />}
          label="Total requested today"
          amount={formatKobo(todayTotals.totalKobo)}
          meta={`${todayTotals.count} submitted application${todayTotals.count === 1 ? "" : "s"} · ${today} (Lagos) · requested amounts only; approvals and disbursements are tracked separately`}
          actions={
            <>
              <Link className="btn btn-sm btn-primary" href="/requests/new">
                <Plus className="icon" aria-hidden="true" /> New request
              </Link>
              <Link className="btn btn-sm" href={showMonth ? "/wallet" : "/wallet?view=month"}>
                <CalendarDays className="icon" aria-hidden="true" /> {showMonth ? "Back to today" : "View Monthly Requested Total"}
              </Link>
            </>
          }
        />
        <div className="tile-col">
          <StatTile tone="blue" icon={<PiggyBank />} label={`This month (${currentMonth})`} value={formatKobo(thisMonth.totalKobo)} hint={`${thisMonth.count} application${thisMonth.count === 1 ? "" : "s"} on ${thisMonth.days.length} day${thisMonth.days.length === 1 ? "" : "s"}`} href="/wallet?view=month" privateValue />
          <StatTile tone="green" icon={<Divide />} label="Average request today" value={formatKobo(avgToday)} hint={todayTotals.count ? `Across ${todayTotals.count} request${todayTotals.count === 1 ? "" : "s"}` : "No requests submitted yet today"} privateValue />
        </div>
      </div>

      {showMonth && m ? (
        <section aria-labelledby="h-month">
          <div className="section-head">
            <h2 id="h-month">Monthly requested total · {month}</h2>
            <form method="get" className="row">
              <input type="hidden" name="view" value="month" />
              <label htmlFor="month" className="small">Month</label>
              <select id="month" name="month" defaultValue={month}>
                {[...new Set([currentMonth, ...months])].sort().reverse().map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
              <button className="btn btn-sm">Show</button>
            </form>
          </div>
          <div className="tile-row">
            <StatTile tone="yellow" icon={<Wallet />} label="Total requested" value={formatKobo(m.totalKobo)} privateValue />
            <StatTile tone="blue" icon={<PiggyBank />} label="Applications" value={m.count} />
            <StatTile tone="green" icon={<CalendarDays />} label="Days with requests" value={m.days.length} />
          </div>
          {m.days.length === 0 ? (
            <p className="qempty">No requests in this month.</p>
          ) : (
            <ul className="item-list">
              {m.days.map((x) => {
                const pct = maxDay > 0n ? Number((BigInt(x.totalKobo) * 100n) / maxDay) : 0;
                return (
                  <li key={x.day}>
                    <Link className="item-card day-card" href={`/wallet?day=${x.day}`}>
                      <span className="day-badge" aria-hidden="true">{x.day.slice(8)}</span>
                      <span className="who">
                        <b>{x.day}</b>
                        <span className="sub">{x.count} application{x.count === 1 ? "" : "s"}</span>
                      </span>
                      <span className="mid day-bar" aria-hidden="true"><i style={{ width: `${Math.max(3, pct)}%` }} /></span>
                      <span className="amount" data-private="">{formatKobo(x.totalKobo)}</span>
                      <span className="acts"><ChevronRight className="icon" aria-hidden="true" /></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="small muted">The monthly total is the sum of the daily balances above; nothing is counted twice.</p>
        </section>
      ) : (
        <section aria-labelledby="h-day">
          <div className="section-head">
            <h2 id="h-day">
              Daily breakdown · {day}
              <span className="count"> · {formatKobo(d.totalKobo)} across {d.count} application{d.count === 1 ? "" : "s"}</span>
            </h2>
            <form method="get" className="row">
              <label htmlFor="day" className="small">Day</label>
              <input id="day" name="day" type="date" defaultValue={day} max={today} />
              <button className="btn btn-sm">Show</button>
            </form>
          </div>
          {d.rows.length === 0 ? (
            <p className="qempty">No applications submitted on this day.</p>
          ) : (
            <ul className="item-list">
              {d.rows.map((r) => {
                const done = ["COMPLETED", "CLOSED"].includes(r.stage) || !!r.disbursed_kobo;
                const step = r.disbursed_kobo ? 3 : r.approved_kobo ? 2 : 1;
                const ended = ["REJECTED", "WITHDRAWN", "EXPIRED"].includes(r.status) || ["REJECTED", "WITHDRAWN", "EXPIRED"].includes(r.stage);
                return (
                  <li key={r.application_id}>
                    <Link className="item-card" href={`/requests/${r.application_id}`}>
                      <Avatar name={r.customer_name} />
                      <span className="who">
                        <b>{r.customer_name ?? "Customer not entered yet"}</b>
                        <span className="sub">
                          <span className="mono">{r.ref}</span> · {r.product_label} · {formatLagos(r.submitted_at)}
                        </span>
                      </span>
                      <span className="amount" data-private="">
                        {formatKobo(r.requested_amount_kobo)}
                        {r.latest_requested_amount_kobo && r.latest_requested_amount_kobo !== r.requested_amount_kobo ? <small>now {formatKobo(r.latest_requested_amount_kobo)}</small> : <small>requested</small>}
                      </span>
                      <span className="mid">
                        {ended ? (
                          <span className="pill pill-red">{STAGE_LABELS[r.stage as Stage] ?? r.status.toLowerCase()}</span>
                        ) : (
                          <Steps steps={["Submitted", "Approved", "Disbursed"]} current={done ? 3 : step} />
                        )}
                        <span className="sub" style={{ display: "block", marginTop: 4 }}>
                          {STAGE_LABELS[r.stage as Stage] ?? r.stage}
                          {r.approved_kobo ? ` · approved ${formatKobo(r.approved_kobo)}` : ""}
                          {r.disbursed_kobo ? ` · disbursed ${formatKobo(r.disbursed_kobo)}` : ""}
                        </span>
                      </span>
                      <span className="acts"><ChevronRight className="icon" aria-hidden="true" /></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
