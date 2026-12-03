"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, FileUp, RotateCcw, Upload } from "lucide-react";
import { chunkedUpload } from "@/lib/chunked-upload";

export interface DocTileItem {
  code: string;
  label: string;
  required: boolean;
  onFile: boolean;
  /** Not uploadable by the viewer here (e.g. prepared by ARAF). */
  readOnly?: boolean;
  note?: string | null;
}

type Phase = { kind: "idle" } | { kind: "uploading"; pct: number } | { kind: "done" } | { kind: "error"; msg: string };

function Tile({ applicationId, item, next }: { applicationId: string; item: DocTileItem; next: boolean }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const upload = (f: File) => {
    setPhase({ kind: "uploading", pct: 0 });
    void chunkedUpload({ file: f, target: "APPLICATION", targetId: applicationId, category: item.code, fields: {}, onProgress: (pct) => setPhase({ kind: "uploading", pct }) }).then((r) => {
      if (input.current) input.current.value = "";
      if (!r.ok && r.expired) {
        window.location.replace(`/session-expired?reason=IDLE_TIMEOUT&next=${encodeURIComponent(location.pathname + location.search)}`);
        return;
      }
      if (r.ok) {
        setPhase({ kind: "done" });
        router.refresh();
      } else if (r.cancelled) setPhase({ kind: "idle" });
      else setPhase({ kind: "error", msg: r.error });
    });
  };
  const busy = phase.kind === "uploading";
  const done = item.onFile || phase.kind === "done";
  return (
    <li className={`doc-tile${done ? " is-done" : item.required ? " is-todo" : ""}${next && !done ? " is-next" : ""}`}>
      <span className="dt-icon" aria-hidden="true">
        {done ? <CheckCircle2 className="icon" /> : <FileUp className="icon" />}
      </span>
      <span className="dt-body">
        <b>{item.label}</b>
        <span className={`pill ${done ? "pill-green" : item.required ? "pill-yellow" : ""}`}>{done ? "On file" : next ? "Upload next" : item.required ? "Required" : "Optional"}</span>
        {item.note && <span className="small muted">{item.note}</span>}
        {phase.kind === "uploading" && (
          <span className="progress-bar" role="progressbar" aria-valuenow={Math.round(phase.pct)} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${item.label}`}>
            <span style={{ width: `${Math.max(4, phase.pct)}%` }} />
          </span>
        )}
        {phase.kind === "error" && (
          <span className="err small" role="alert">
            {phase.msg}
          </span>
        )}
      </span>
      {!item.readOnly && (
        <>
          <input ref={input} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx" onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} aria-label={`Choose a file for ${item.label}`} />
          <button type="button" className={`btn btn-sm${next && !done ? " btn-primary" : ""}`} disabled={busy} onClick={() => input.current?.click()}>
            {phase.kind === "error" ? <RotateCcw className="icon" aria-hidden="true" /> : <Upload className="icon" aria-hidden="true" />}
            {busy ? `${Math.round((phase as { pct: number }).pct)}%` : done ? "Replace" : phase.kind === "error" ? "Try again" : "Upload"}
          </button>
        </>
      )}
    </li>
  );
}

/** One card per document: what it is, whether it is on file, and its own upload button. */
export function DocTiles({ applicationId, items, title, intro }: { applicationId: string; items: DocTileItem[]; title?: string; intro?: string }) {
  const done = items.filter((i) => i.onFile).length;
  const required = items.filter((i) => i.required);
  const requiredDone = required.filter((i) => i.onFile).length;
  // Only the next outstanding required document is highlighted, so the list reads as one step at a time.
  const nextCode = items.find((i) => i.required && !i.onFile && !i.readOnly)?.code ?? null;
  return (
    <section className="doc-tiles-wrap" aria-label={title ?? "Documents"}>
      {title && (
        <div className="dt-head">
          <h3>{title}</h3>
          <span className="small muted">
            {requiredDone} of {required.length} required on file{done > requiredDone ? ` · ${done - requiredDone} optional` : ""}
          </span>
        </div>
      )}
      {intro && <p className="small muted" style={{ margin: "0 0 8px" }}>{intro}</p>}
      <span className="dt-meter" aria-hidden="true">
        <span style={{ width: `${required.length ? (requiredDone / required.length) * 100 : 100}%` }} />
      </span>
      <ul className="doc-tiles">
        {items.map((i) => (
          <Tile key={i.code} applicationId={applicationId} item={i} next={i.code === nextCode} />
        ))}
      </ul>
    </section>
  );
}
