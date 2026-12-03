import { formatKobo } from "@/server/money";
import type { DailySummary, PerformanceBlock } from "@/server/domain/performance";

const pct = (n: number) => `${n.toLocaleString("en-NG", { maximumFractionDigits: 1 })}%`;

/** One scope (me, or my team): this month against target, pace, and what is in progress. */
function Block({ b }: { b: PerformanceBlock }) {
  const hasTarget = !!(b.target && b.target.valueTargetId);
  const bar = b.achievementPercent === null ? null : Math.max(0, Math.min(100, b.achievementPercent));
  const pipeline = (
    [
      ["draft", "drafts", b.pipeline.drafts],
      ["in review", "in review", b.pipeline.inReview],
      ["returned for correction", "returned for correction", b.pipeline.correction],
      ["approved, awaiting disbursement", "approved, awaiting disbursement", b.pipeline.approvedNotDisbursed],
    ] as const
  ).filter(([, , n]) => n > 0);
  return (
    <section className="perf-card" aria-label={b.label}>
      <h3>{b.label}</h3>

      <div className="perf-group">
        <span className="perf-k">This month</span>
        <div className="perf-big">
          {formatKobo(b.mtd.valueKobo)}
          <span className="perf-sub">
            {" "}
            disbursed · {b.mtd.count} request{b.mtd.count === 1 ? "" : "s"}
          </span>
        </div>
        {hasTarget ? (
          <>
            <span className="perf-bar" role="img" aria-label={`${pct(b.achievementPercent ?? 0)} of target`}>
              <span style={{ width: `${bar ?? 0}%` }} />
            </span>
            <div className="perf-sub">
              <strong>{pct(b.achievementPercent ?? 0)}</strong> of {formatKobo(b.target!.value)} target
              {b.target?.countTargetId ? ` · ${b.mtd.count} of ${b.target.count} requests` : ""}
            </div>
          </>
        ) : (
          <div className="perf-sub muted">No monthly target set yet</div>
        )}
      </div>

      <div className="perf-group">
        <span className="perf-k">Pace</span>
        <dl className="perf-rows">
          <div>
            <dt>Per working day so far</dt>
            <dd>{formatKobo(b.runRateKobo)}</dd>
          </div>
          {b.requiredDailyKobo !== null && (
            <div>
              <dt>Needed per day to hit target</dt>
              <dd>{formatKobo(b.requiredDailyKobo)}</dd>
            </div>
          )}
          <div>
            <dt>Projected month end</dt>
            <dd>{formatKobo(b.projectedKobo)}</dd>
          </div>
        </dl>
      </div>

      <div className="perf-group">
        <span className="perf-k">In progress</span>
        {pipeline.length ? (
          <ul className="perf-pills">
            {pipeline.map(([one, many, n]) => (
              <li key={one}>
                <strong>{n}</strong> {n === 1 ? one : many}
              </li>
            ))}
          </ul>
        ) : (
          <div className="perf-sub muted">Nothing in progress</div>
        )}
        <div className="perf-foot">
          {b.pipeline.submittedToday} submitted today · Last disbursement:{" "}
          {b.yesterday.date ? `${formatKobo(b.yesterday.valueKobo)} on ${b.yesterday.date}` : "none yet"}
        </div>
      </div>
    </section>
  );
}

export function PerformanceSummary({ s }: { s: DailySummary }) {
  return (
    <div className="perf">
      <div className="perf-meta">
        <span className="muted">
          {s.day} · working day {s.workingDays.elapsed} of {s.workingDays.total} ({s.workingDays.remaining} left)
        </span>
        <span className={`badge ${s.awaitingMe ? "badge-yellow" : ""}`}>
          {s.awaitingMe} in your action queue
        </span>
      </div>
      <div className="perf-cards">
        {s.mine && <Block b={s.mine} />}
        {s.teams.map((t) => (
          <Block key={t.label} b={t} />
        ))}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {s.teams.length > 0 ? "Your own requests are included in your team's total. " : ""}From disbursements recorded in ARAF (Lagos dates); working days exclude weekends and public holidays.
      </p>
    </div>
  );
}
