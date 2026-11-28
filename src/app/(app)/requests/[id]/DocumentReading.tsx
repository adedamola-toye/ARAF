import { Sparkles } from "lucide-react";
import type { DocumentReadingRow, DocumentReadingView } from "@/server/domain/document-reader";
import { formatLagos } from "@/server/time";
import { ReadDocumentsNow, RevealReadingNumbers } from "./ReaderClient";

const ic = { className: "icon", "aria-hidden": true } as const;
const SEV = { HIGH: "badge-red", MEDIUM: "badge-warn", LOW: "" } as const;
const DISCLAIMER = "AI suggestion. Check it against the document; it is not a verification and does not approve, reject or block anything.";

/**
 * One quiet panel above the documents table: how far the reader has got and what the cross-check found.
 * Collapsed unless the cross-check found something serious.
 */
export function ReadingPanel({ v, applicationId }: { v: DocumentReadingView; applicationId: string }) {
  if (!v.on) return null;
  const findings = v.review?.findings ?? [];
  const high = findings.filter((f) => f.severity === "HIGH").length;
  const progress = v.total === 0 ? "No documents to read yet" : v.pending ? `Reading: ${v.read} of ${v.total} read, ${v.pending} to go` : `${v.read} of ${v.total} documents read`;
  const meta = findings.length ? `${findings.length} thing${findings.length === 1 ? "" : "s"} to check` : v.review ? "No disagreements found" : "";
  return (
    <details className="card reader-panel" open={high > 0}>
      <summary>
        <Sparkles {...ic} />
        <strong>ARAF document reading</strong>
        <span className="muted small">· {progress}{meta ? ` · ${meta}` : ""}</span>
      </summary>
      <div className="stack" style={{ gap: "var(--space-2)", marginTop: "var(--space-2)" }}>
        {!v.configured && <p className="small" role="status">The reader is on but the server has no AI provider key yet, so nothing has been sent.</p>}
        {v.review && (
          <>
            <p className="small" style={{ margin: 0 }}>{v.review.summary}</p>
            {findings.length > 0 && (
              <ul className="plain-list small reader-findings">
                {findings.map((f, i) => (
                  <li key={i}>
                    <span className={`badge ${SEV[f.severity]}`}>{f.severity === "HIGH" ? "Check first" : f.severity === "MEDIUM" ? "Check" : "Note"}</span> {f.text}
                    {f.documents.length > 0 && <span className="muted"> ({f.documents.join(", ")})</span>}
                  </li>
                ))}
              </ul>
            )}
            <p className="small muted" style={{ margin: 0 }}>Cross-check of {v.review.documents_read} document(s), {formatLagos(v.review.created_at)}.</p>
          </>
        )}
        <p className="small muted" style={{ margin: 0 }}>{DISCLAIMER} Each document&apos;s reading is under its name below.</p>
        {v.configured && v.total > 0 && <div><ReadDocumentsNow applicationId={applicationId} label={v.pending ? "Read the rest now" : "Read again"} /></div>}
      </div>
    </details>
  );
}

/** The reading of one document, under its name in the table. */
export function ReadingNote({ r }: { r: (DocumentReadingRow & { has_numbers?: boolean }) | undefined }) {
  if (!r) return null;
  if (r.status !== "READ") {
    return <div className="muted small reader-note">ARAF: {r.status === "FAILED" ? `could not read it (${r.skip_reason})` : r.skip_reason}</div>;
  }
  const flagged = r.issues.length + (r.matches_category === false ? 1 : 0);
  return (
    <details className="reader-note small">
      <summary>
        ARAF: {r.detected_type}
        {r.matches_category === false && <span className="badge badge-warn">Not what it was uploaded as</span>}
        {flagged > 0 ? <span className="muted"> · {flagged} to check</span> : <span className="muted"> · nothing flagged</span>}
      </summary>
      <p style={{ margin: "4px 0" }}>{r.summary}</p>
      {r.issues.length > 0 && (
        <ul className="plain-list">
          {r.issues.map((x, i) => <li key={i}><span className={`badge ${SEV[x.severity]}`}>{x.severity === "HIGH" ? "Check first" : x.severity === "MEDIUM" ? "Check" : "Note"}</span> {x.text}</li>)}
        </ul>
      )}
      {r.fields.length > 0 && (
        <dl className="reader-fields">
          {r.fields.map((f, i) => (
            <div key={i}><dt className="muted">{f.name}</dt><dd>{f.value}</dd></div>
          ))}
        </dl>
      )}
      {r.has_numbers && <RevealReadingNumbers readingId={r.id} />}
      <p className="muted" style={{ margin: "4px 0 0" }}>{DISCLAIMER}</p>
    </details>
  );
}
