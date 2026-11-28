"use client";
import { startTransition, useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Eye, Upload } from "lucide-react";
import { bookingDirectoryAction } from "./actions";
import type { ImportSummary } from "@/server/domain/booking-directory";

/** Choose a file → preview (nothing saved) → import. The file is held in state between the two steps. */
export function DirectoryFileForm({ kind, hint }: { kind: "branches" | "staff"; hint: string }) {
  const [state, action, pending] = useActionState(bookingDirectoryAction, {});
  const [file, setFile] = useState<File | null>(null);
  const [previewed, setPreviewed] = useState<File | null>(null);
  const [intent, setIntent] = useState("preview");
  const router = useRouter();
  const out = useRef<HTMLDivElement>(null);
  const s = state.data as ImportSummary | undefined;
  useEffect(() => {
    if (state.ok || state.error) out.current?.focus();
    if (s && !s.dryRun) router.refresh();
  }, [state, s, router]);
  const current = !!previewed && previewed === file;
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const next = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "import" ? "import" : "preview";
    if (!file) return;
    setIntent(next);
    if (next === "preview") setPreviewed(file);
    const fd = new FormData();
    fd.set("kind", kind);
    fd.set("intent", next);
    fd.set("file", file);
    startTransition(() => action(fd));
  };
  const id = `bd-${kind}`;
  return (
    <form className="stack" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor={id}>File (.csv or .xlsx)</label>
        <input id={id} type="file" accept=".csv,.xlsx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-describedby={`${id}-hint`} />
        <span className="hint" id={`${id}-hint`}>{hint}</span>
      </div>
      <div className="row">
        <button type="submit" value="preview" className="btn btn-dark" disabled={pending || !file}>
          <Eye className="icon" aria-hidden="true" /> {pending && intent === "preview" ? "Checking…" : "Preview changes"}
        </button>
        {s?.dryRun && current && s.errors.length === 0 && s.created + s.updated > 0 && (
          <button type="submit" value="import" className="btn btn-primary" disabled={pending}>
            <Upload className="icon" aria-hidden="true" /> {pending && intent === "import" ? "Importing…" : `Import ${s.created + s.updated} change(s)`}
          </button>
        )}
      </div>
      <div ref={out} tabIndex={-1} aria-live="polite">
        {state.error && (
          <div className="alert alert-error" role="alert">
            <AlertTriangle className="icon" aria-hidden="true" />
            <span>{state.error}</span>
          </div>
        )}
        {s && (current || !s.dryRun) && (
          <div className={`alert ${s.errors.length ? "alert-error" : "alert-success"}`} role="status">
            {s.errors.length ? <AlertTriangle className="icon" aria-hidden="true" /> : <CheckCircle2 className="icon" aria-hidden="true" />}
            <div>
              <p style={{ margin: 0 }}>{state.message}</p>
              {s.errors.length > 0 && (
                <>
                  <p className="small" style={{ margin: "6px 0 4px" }}>Fix these rows and preview again. Nothing is imported while the file has problems.</p>
                  <ul className="small" style={{ margin: 0, maxHeight: 220, overflowY: "auto" }}>
                    {s.errors.slice(0, 200).map((er) => (
                      <li key={`${er.row}-${er.message}`}>Row {er.row}: {er.message}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </form>
  );
}
