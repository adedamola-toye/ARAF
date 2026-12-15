"use client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/forms";
import { confirmFundingAdviceAction, customerFundedAction, insuranceNoFundsAction } from "./closing-actions";

/** From the start of a request: the originator confirms they told the customer to fund their AltBank account. */
export function FundingAdviceConfirm({ applicationId }: { applicationId: string }) {
  return (
    <ActionForm action={confirmFundingAdviceAction} className="row">
      <input type="hidden" name="applicationId" value={applicationId} />
      <SubmitButton className="btn btn-primary btn-sm">I have told the customer</SubmitButton>
    </ActionForm>
  );
}

/** The Insurance desk found no money to debit: step the request down until the customer funds it. */
export function NoFundsForm({ applicationId }: { applicationId: string }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="btn btn-sm btn-danger" onClick={() => setOpen(true)}>
        No money in the customer&apos;s account…
      </button>
    );
  return (
    <ActionForm action={insuranceNoFundsAction}>
      <input type="hidden" name="applicationId" value={applicationId} />
      <p className="small" style={{ margin: 0 }}>
        The request is stepped down (every action paused) and the RM is told to get the customer to fund the account. It resumes by itself once you confirm the insurance.
      </p>
      <div className="field">
        <label htmlFor={`nf-${applicationId}`}>Note for the RM (optional)</label>
        <textarea id={`nf-${applicationId}`} name="note" rows={2} maxLength={500} placeholder="e.g. Balance ₦0.00 at 10:40" />
      </div>
      <div className="row">
        <SubmitButton className="btn btn-sm btn-danger">Step down the request</SubmitButton>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </ActionForm>
  );
}

/** The RM tells the Insurance desk the customer has now funded their account. */
export function CustomerFundedButton({ applicationId }: { applicationId: string }) {
  return (
    <ActionForm action={customerFundedAction} className="row">
      <input type="hidden" name="applicationId" value={applicationId} />
      <SubmitButton className="btn btn-primary btn-sm">Customer has funded: tell the desk</SubmitButton>
    </ActionForm>
  );
}
