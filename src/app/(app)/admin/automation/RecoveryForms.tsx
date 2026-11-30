"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { jobRecoveryAction, resolveAlertAction } from "./actions";

/** Restart or cancel a failed task. Both need a reason; the server checks the Super Admin role again. */
export function JobRecovery({ jobId, canCancel }: { jobId: string; canCancel: boolean }) {
  return (
    <details>
      <summary className="small">Recover</summary>
      <ActionForm action={jobRecoveryAction} className="stack" resetOnSuccess>
        <input type="hidden" name="jobId" value={jobId} />
        <label className="sr-only" htmlFor={`r-${jobId}`}>Reason</label>
        <input id={`r-${jobId}`} name="reason" required minLength={5} placeholder="Reason (e.g. Periculum restored)" />
        <div className="row">
          <SubmitButton className="btn btn-sm btn-primary" name="op" value="retry">Restart</SubmitButton>
          {canCancel && <SubmitButton className="btn btn-sm" name="op" value="cancel">Cancel task</SubmitButton>}
        </div>
      </ActionForm>
    </details>
  );
}

export function AlertResolve({ alertId }: { alertId: string }) {
  return (
    <details>
      <summary className="small">Resolve</summary>
      <ActionForm action={resolveAlertAction} className="stack" resetOnSuccess>
        <input type="hidden" name="alertId" value={alertId} />
        <label className="sr-only" htmlFor={`n-${alertId}`}>How it was dealt with</label>
        <input id={`n-${alertId}`} name="note" required minLength={5} placeholder="How it was dealt with" />
        <SubmitButton className="btn btn-sm btn-primary">Mark resolved</SubmitButton>
      </ActionForm>
    </details>
  );
}
