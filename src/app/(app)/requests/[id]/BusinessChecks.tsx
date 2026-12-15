import { AlertTriangle, Check, Clock3, ShieldCheck, X } from "lucide-react";
import { db } from "@/server/db";
import { formatLagos } from "@/server/time";
import { CHECK_LABELS, acknowledgementsFor, businessChecksFor, openItems, type BusinessCheckRow, type Finding } from "@/server/domain/business-checks";
import { AcknowledgeBusinessChecks, RerunBusinessCheck } from "./BusinessCheckForms";

const STATUS: Record<BusinessCheckRow["status"], { label: string; cls: string }> = {
  PENDING: { label: "Running", cls: "badge-yellow" },
  COMPLETED: { label: "Done", cls: "badge-green" },
  FAILED: { label: "Failed", cls: "badge-red" },
  SKIPPED: { label: "Skipped", cls: "badge-dark" },
  NEEDS_CUSTOMER: { label: "Needs the customer", cls: "badge-warn" },
};

function Line({ f }: { f: Finding }) {
  const Icon = f.level === "HIGH" ? X : f.level === "WATCH" ? AlertTriangle : Check;
  return (
    <li className={`bc-f bc-${f.level.toLowerCase()}`}>
      <Icon className="icon" aria-hidden="true" />
      <span>
        <span className="sr-only">{f.level === "HIGH" ? "Flagged: " : f.level === "WATCH" ? "Review: " : "Clear: "}</span>
        {f.text}
      </span>
    </li>
  );
}

/**
 * Indicina business checks on a business request: CAC and TIN for the business, BVN identity and credit bureau for
 * the proprietor or each director. Rendered only when checks exist. The credit reviewer holding the request records
 * a reason to move on while something is open or flagged; the approvers see it.
 */
export async function BusinessChecks({ appId, canAct, isSuperAdmin }: { appId: string; canAct: boolean; isSuperAdmin: boolean }) {
  const rows = await businessChecksFor(db, appId);
  if (!rows.length) return null;
  const acks = await acknowledgementsFor(db, appId);
  const open = openItems(rows);
  const covered = !!acks[0] && open.every((o) => acks[0].open_items.includes(o));
  const groups = new Map<string, BusinessCheckRow[]>();
  for (const r of rows) groups.set(r.subject_label, [...(groups.get(r.subject_label) ?? []), r]);
  const flagged = rows.filter((r) => (r.findings ?? []).some((f) => f.level === "HIGH")).length;
  const running = rows.filter((r) => r.status === "PENDING").length;
  const test = rows.some((r) => r.source === "FIXTURE");
  return (
    <section className="card bc" aria-labelledby="bc-h" id="business-checks">
      <header className="bc-head">
        <span className="bc-ic" aria-hidden="true">
          <ShieldCheck className="icon" />
        </span>
        <div>
          <h2 id="bc-h">Business checks</h2>
          <p className="small muted">
            Indicina · {flagged ? `${flagged} flagged` : "nothing flagged"}
            {running ? ` · ${running} running` : ""}
            {test ? " · labelled test data" : ""}
          </p>
        </div>
      </header>
      {[...groups.entries()].map(([who, list]) => (
        <div key={who} className="bc-group">
          <h3>{who}</h3>
          {list.map((r) => (
            <div key={r.id} className="bc-row">
              <div className="bc-row-head">
                <span className="bc-name">
                  {CHECK_LABELS[r.check_type]}
                  {r.input_last4 ? <span className="muted small"> · ending {r.input_last4}</span> : null}
                </span>
                <span className={`badge ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
              </div>
              {r.status === "PENDING" ? (
                <p className="small muted bc-note">
                  <Clock3 className="icon" aria-hidden="true" /> Waiting for Indicina{r.attempts > 1 && r.error_message ? `: ${r.error_message}` : ""}.
                </p>
              ) : r.status === "COMPLETED" ? (
                <ul className="bc-list">{(r.findings ?? []).map((f, i) => <Line key={i} f={f} />)}</ul>
              ) : (
                <p className="small bc-note">{r.error_message}</p>
              )}
              {(r.status === "FAILED" || r.status === "NEEDS_CUSTOMER") && (canAct || isSuperAdmin) && <RerunBusinessCheck applicationId={appId} checkId={r.id} />}
              {r.completed_at && <p className="small muted bc-when">{formatLagos(r.completed_at)}</p>}
            </div>
          ))}
        </div>
      ))}
      {open.length > 0 && canAct && !covered && (
        <div className="bc-ack">
          <p className="small" style={{ margin: 0 }}>
            <b>Before you move the request on:</b> {open.length} item{open.length === 1 ? " is" : "s are"} open or flagged. Wait for the checks, or record why the request can go forward.
          </p>
          <AcknowledgeBusinessChecks applicationId={appId} />
        </div>
      )}
      {acks.length > 0 && (
        <div className="bc-reasons">
          <h3>Reasons recorded</h3>
          {acks.map((a) => (
            <div key={a.id} className="bc-reason">
              <p className="small" style={{ margin: 0 }}>
                <b>{a.staff_name}</b> · {formatLagos(a.created_at)}
              </p>
              <p className="small" style={{ margin: "2px 0" }}>
                {a.reason}
              </p>
              <p className="small muted" style={{ margin: 0 }}>
                Open at the time: {a.open_items.join("; ")}
              </p>
            </div>
          ))}
        </div>
      )}
      <p className="small muted bc-foot">The checks inform the decision; they never decide it. Full reports are stored encrypted.</p>
    </section>
  );
}
