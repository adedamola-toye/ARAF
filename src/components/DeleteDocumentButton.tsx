"use client";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteDocumentAction } from "@/app/(app)/requests/actions";

/**
 * Remove a document uploaded in error. With `needsReason` (after submission) the officer says why before removing;
 * the reason is kept in the audit trail. If the file replaced an earlier version, that version becomes current again.
 */
export function DeleteDocumentButton({ documentId, label = "Remove", needsReason = false }: { documentId: string; label?: string; needsReason?: boolean }) {
  const router = useRouter();
  const uid = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const run = (why?: string) => {
    setError(null);
    startTransition(async () => {
      const r = await deleteDocumentAction(documentId, why);
      if (r.ok) {
        setAsking(false);
        router.refresh();
      } else setError(r.error ?? "Could not remove the document.");
    });
  };
  if (needsReason && asking)
    return (
      <span className="del-doc">
        <label className="sr-only" htmlFor={`${uid}-r`}>
          Why is this document being removed?
        </label>
        <input id={`${uid}-r`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why remove it? e.g. wrong customer's file" autoFocus />
        <button type="button" className="btn btn-sm btn-danger" disabled={pending || reason.trim().length < 5} onClick={() => run(reason)}>
          {pending ? "Removing…" : "Remove"}
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={pending} onClick={() => setAsking(false)}>
          Cancel
        </button>
        {error && <span className="small err">{error}</span>}
      </span>
    );
  return (
    <span className="row" style={{ gap: 6, display: "inline-flex", alignItems: "center" }}>
      <button
        type="button"
        className="btn btn-sm btn-ghost"
        disabled={pending}
        onClick={() => {
          if (needsReason) return setAsking(true);
          if (!window.confirm("Remove this document? If it replaced an earlier version, that version becomes current again.")) return;
          run();
        }}
      >
        {pending ? "Removing…" : label}
      </button>
      {error && <span className="small err">{error}</span>}
    </span>
  );
}
