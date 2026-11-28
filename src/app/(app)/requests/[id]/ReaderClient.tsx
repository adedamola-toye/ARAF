"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { readDocumentsNowAction } from "./reader-actions";

export function ReadDocumentsNow({ applicationId, label }: { applicationId: string; label: string }) {
  return (
    <ActionForm action={readDocumentsNowAction}>
      <input type="hidden" name="applicationId" value={applicationId} />
      <SubmitButton className="btn btn-sm">{label}</SubmitButton>
    </ActionForm>
  );
}
