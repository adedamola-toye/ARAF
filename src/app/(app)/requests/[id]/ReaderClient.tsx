"use client";
import { Eye } from "lucide-react";
import { ActionForm, FormMessages, SubmitButton } from "@/components/forms";
import { readDocumentsNowAction, revealReadingNumbersAction } from "./reader-actions";

export function ReadDocumentsNow({ applicationId, label }: { applicationId: string; label: string }) {
  return (
    <ActionForm action={readDocumentsNowAction}>
      <input type="hidden" name="applicationId" value={applicationId} />
      <SubmitButton className="btn btn-sm">{label}</SubmitButton>
    </ActionForm>
  );
}

/** Full account numbers and BVNs read from one document, revealed on request (audited). */
export function RevealReadingNumbers({ readingId }: { readingId: string }) {
  return (
    <ActionForm action={revealReadingNumbersAction} refreshOnSuccess={false} showMessages={false}>
      {(state) => {
        const d = state.data as { name: string; value: string }[] | undefined;
        return (
          <>
            <input type="hidden" name="readingId" value={readingId} />
            <FormMessages state={{ error: state.error }} />
            {d ? (
              <div className="highlight small" role="status" style={{ marginTop: 6 }}>
                {d.map((x, i) => (
                  <div key={i}>{x.name}: <span className="mono">{x.value}</span></div>
                ))}
                <div className="muted">As read from the document. Check against the document before you use it. This reveal was recorded in the audit trail.</div>
              </div>
            ) : (
              <div style={{ marginTop: 6 }}>
                <SubmitButton className="btn btn-sm"><Eye className="icon" aria-hidden="true" /> Show full account number / BVN (audited)</SubmitButton>
              </div>
            )}
          </>
        );
      }}
    </ActionForm>
  );
}
