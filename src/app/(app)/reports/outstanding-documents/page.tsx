import Link from "next/link";
import { AlarmClock, CheckCircle2, FileSpreadsheet, FileWarning, FolderOpen, ListChecks } from "lucide-react";
import { requireUser } from "../../../_lib/auth";
import { db } from "@/server/db";
import { outstandingDocsReport, outstandingScope } from "@/server/domain/outstanding-docs";
import { auditOutsideTx } from "@/server/audit";
import { formatKobo } from "@/server/money";
import { PageHeader } from "@/components/PageHeader";
import { Avatar, StatTile, TileRow } from "@/components/ui/Tiles";

export const metadata = { title: "Outstanding documents" };
export const dynamic = "force-dynamic";

const ic = { className: "icon", "aria-hidden": true } as const;
const PACK: Record<string, [string, string]> = {
  RETURNED: ["pill-green", "Customer returned signed pack online"],
  OPENED: ["pill-blue", "Customer opened the link, not submitted"],
  SENT: ["pill", "Link sent, not opened"],
};

export default async function OutstandingDocuments({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { session, ctx } = await requireUser();
  const scope = await outstandingScope(db, session.staffId);
  const sp = await searchParams;
  const r = await outstandingDocsReport(db, scope, ctx.now);
  await auditOutsideTx(ctx, { action: "REPORT_VIEW", details: { report: "OUTSTANDING_DOCUMENTS", rows: r.rows.length } });

  const showReady = sp.show === "all";
  const rows = r.rows.filter((x) => (showReady || x.outstanding.length > 0) && (!sp.team || x.team === sp.team) && (!sp.initiator || x.initiatorId === sp.initiator));
  const qs = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams(Object.entries({ team: sp.team, initiator: sp.initiator, show: sp.show, ...p }).filter(([, v]) => v) as [string, string][]);
    const s = u.toString();
    return `/reports/outstanding-documents${s ? `?${s}` : ""}`;
  };
  const filterName = sp.initiator ? r.rows.find((x) => x.initiatorId === sp.initiator)?.initiator : sp.team;
  const t = r.totals;

  return (
    <>
      <PageHeader
        eyebrow="Reports"
        title="Outstanding documents"
        intro={`Requests at offer pack or disbursement stage and what the initiator still has to provide, by team. ${scope.all ? (scope.regions ? `States: ${scope.regions.join(", ")}.` : "Bank-wide.") : "Requests you initiated or supervise."}`}
        actions={
          <span className="row">
            <a className="btn" href="/api/reports/outstanding-documents?format=csv">
              CSV
            </a>
            <a className="btn btn-primary" href="/api/reports/outstanding-documents?format=xlsx">
              <FileSpreadsheet {...ic} /> Download Excel
            </a>
          </span>
        }
      />

      <TileRow label="Summary">
        <StatTile tone="blue" icon={<FolderOpen {...ic} />} label="At pack or disbursement" value={t.requests} />
        <StatTile tone="red" icon={<FileWarning {...ic} />} label="With documents outstanding" value={t.withOutstanding} href={qs({ show: undefined })} />
        <StatTile tone="yellow" icon={<ListChecks {...ic} />} label="Items outstanding" value={t.items} />
        <StatTile tone="violet" icon={<AlarmClock {...ic} />} label="Waiting over 3 days" value={t.overThreeDays} />
        <StatTile tone="green" icon={<CheckCircle2 {...ic} />} label="Ready, nothing outstanding" value={t.ready} href={qs({ show: "all" })} />
      </TileRow>

      <div className="section-head">
        <h2>By team</h2>
        <span className="count">{r.teams.length} {r.teams.length === 1 ? "team" : "teams"}</span>
      </div>
      {r.teams.length === 0 ? (
        <p className="card muted">No requests are at offer pack or disbursement stage.</p>
      ) : (
        <ul className="team-grid">
          {r.teams.map((tm) => (
            <li key={tm.key} className={`team-card${sp.team === tm.team ? " is-active" : ""}`}>
              <div className="team-top">
                <Link href={qs({ team: tm.team, initiator: undefined })} className="team-name">
                  {tm.team}
                </Link>
                <span className={`pill ${tm.outstandingItems ? "pill-red" : "pill-green"}`}>{tm.outstandingItems ? `${tm.outstandingItems} outstanding` : "All in"}</span>
              </div>
              <dl className="team-lines">
                <div>
                  <dt>Team Lead</dt>
                  <dd>{tm.teamLead ?? "—"}</dd>
                </div>
                <div>
                  <dt>Unit Head</dt>
                  <dd>{tm.unitHead ?? "—"}</dd>
                </div>
              </dl>
              <ul className="team-people">
                {tm.initiators.map((p) => (
                  <li key={p.id}>
                    <Link href={qs({ initiator: p.id, team: undefined })}>
                      <Avatar name={p.name} size={26} />
                      <span className="nm">{p.name}</span>
                      <span className="ct">
                        {p.items} {p.items === 1 ? "item" : "items"} · {p.requests} {p.requests === 1 ? "request" : "requests"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      <div className="section-head">
        <h2>{showReady ? "All requests" : "Outstanding by request"}{filterName ? ` · ${filterName}` : ""}</h2>
        <span className="count">
          {rows.length} {rows.length === 1 ? "request" : "requests"}
          {(sp.team || sp.initiator || showReady) && (
            <>
              {" · "}
              <Link href="/reports/outstanding-documents">Clear filter</Link>
            </>
          )}
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="card muted">Nothing outstanding here.</p>
      ) : (
        <ul className="item-list">
          {rows.map((x) => (
            <li key={x.id} className="item-card outstanding-card">
              <Avatar name={x.initiator} />
              <span className="who">
                <b>{x.initiator}</b>
                <span className="sub">
                  {x.team}
                  {x.teamLead ? ` · TL ${x.teamLead}` : ""}
                  {x.unitHead ? ` · UH ${x.unitHead}` : ""}
                </span>
                <span className="sub">
                  <span className="mono">{x.ref}</span> · {x.customer} · {x.product}
                </span>
              </span>
              <span className="amount" data-private="">
                {formatKobo(x.amountKobo)}
                <small>
                  {x.stageLabel} · {x.daysWaiting === 0 ? "today" : `${x.daysWaiting} ${x.daysWaiting === 1 ? "day" : "days"}`}
                </small>
              </span>
              <span className="mid owed">
                {x.outstanding.length === 0 ? (
                  <span className="pill pill-green">Nothing outstanding</span>
                ) : (
                  x.outstanding.map((o) => (
                    <span key={o} className={`pill ${x.daysWaiting > 3 ? "pill-red" : "pill-yellow"}`}>
                      {o}
                    </span>
                  ))
                )}
                {x.customerPack && <span className={`pill ${PACK[x.customerPack][0]}`}>{PACK[x.customerPack][1]}</span>}
              </span>
              <span className="acts">
                <Link className="btn btn-sm" href={`/requests/${x.id}#closing-documents`}>
                  Open
                </Link>
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
