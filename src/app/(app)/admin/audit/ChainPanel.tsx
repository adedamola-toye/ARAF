"use client";
import { ShieldCheck } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/forms";
import { verifyChainAction } from "./chain-actions";

export function VerifyChain() {
  return (
    <ActionForm action={verifyChainAction} className="row">
      <SubmitButton className="btn btn-sm">
        <ShieldCheck className="icon" aria-hidden="true" /> Verify now
      </SubmitButton>
    </ActionForm>
  );
}
