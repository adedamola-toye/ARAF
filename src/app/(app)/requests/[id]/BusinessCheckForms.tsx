"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { acknowledgeBusinessChecksAction, rerunBusinessCheckAction } from "./business-check-actions";

export function AcknowledgeBusinessChecks({ applicationId }: { applicationId: string }) {
  return (
    <ActionForm action={acknowledgeBusinessChecksAction} resetOnSuccess>
      {(st) => (
        <>
          <input type="hidden" name="applicationId" value={applicationId} />
          <div className="field">
            <label htmlFor="bc-reason">Why can this request go forward?</label>
            <textarea id="bc-reason" name="reason" rows={3} maxLength={1000} placeholder="e.g. CAC reactivation certificate dated this week is on file." aria-invalid={!!st.fields?.reason} />
            {st.fields?.reason && <p className="err">{st.fields.reason}</p>}
          </div>
          <div>
            <SubmitButton className="btn btn-sm">Record reason</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function RerunBusinessCheck({ applicationId, checkId }: { applicationId: string; checkId: string }) {
  return (
    <ActionForm action={rerunBusinessCheckAction} className="bc-rerun">
      <input type="hidden" name="applicationId" value={applicationId} />
      <input type="hidden" name="checkId" value={checkId} />
      <SubmitButton className="btn btn-ghost btn-sm">Run again</SubmitButton>
    </ActionForm>
  );
}
