"use client";
import { useState } from "react";
import { ActionForm, ReasonAction, SubmitButton } from "@/components/forms";
import { pwaCaseAction, pwaRetryCallbacksAction } from "../actions";

const DANGER = new Set(["REJECT", "RETURN_VENDOR_PAYMENT"]);

/** Booking / payment: the booking or payment reference, the amount, and a note. */
function ReferenceAction({ caseId, lockVersion, action, label, amountKobo, amountText }: { caseId: string; lockVersion: number; action: string; label: string; amountKobo?: string; amountText?: string }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
        {label}…
      </button>
    );
  const payment = action === "RECORD_VENDOR_PAYMENT";
  return (
    <ActionForm action={pwaCaseAction}>
      <input type="hidden" name="caseId" value={caseId} />
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="lockVersion" value={String(lockVersion)} />
      {payment && amountKobo && <input type="hidden" name="amountKobo" value={amountKobo} />}
      {payment && amountText && (
        <p className="muted small">
          Amount paid to the vendor: <strong>{amountText}</strong> (the financed amount).
        </p>
      )}
      <div className="field">
        <label htmlFor={`ref-${action}`}>{payment ? "Payment reference (from the payment system)" : "Booking reference"}</label>
        <input id={`ref-${action}`} name="reference" required minLength={3} maxLength={80} autoComplete="off" />
      </div>
      <div className="field">
        <label htmlFor={`note-${action}`}>Note</label>
        <textarea id={`note-${action}`} name="reason" required minLength={3} placeholder={payment ? "e.g. Paid by NIP from the financing GL" : "e.g. Booked as Murabaha facility"} />
      </div>
      <div className="row">
        <SubmitButton className="btn btn-dark">{`Confirm: ${label.toLowerCase()}`}</SubmitButton>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </ActionForm>
  );
}

export function CaseActions({ caseId, lockVersion, actions, amountKobo, amountText }: { caseId: string; lockVersion: number; actions: { action: string; label: string; placeholder: string }[]; amountKobo?: string; amountText?: string }) {
  if (actions.length === 0) return <p className="muted">No action is open to you at this stage.</p>;
  return (
    <div className="stack">
      {actions.map((a) =>
        a.action === "RECORD_BOOKING" || a.action === "RECORD_VENDOR_PAYMENT" ? (
          <ReferenceAction key={a.action} caseId={caseId} lockVersion={lockVersion} action={a.action} label={a.label} amountKobo={amountKobo} amountText={amountText} />
        ) : (
        <ReasonAction
          key={a.action}
          action={pwaCaseAction}
          hidden={{ caseId, action: a.action, lockVersion: String(lockVersion) }}
          label={a.label}
          danger={DANGER.has(a.action)}
          placeholder={a.placeholder}
        />
        ),
      )}
    </div>
  );
}

export function RetryCallbacks({ caseId }: { caseId: string }) {
  return (
    <ActionForm action={pwaRetryCallbacksAction}>
      <input type="hidden" name="caseId" value={caseId} />
      <SubmitButton className="btn btn-dark">Send the undelivered updates to Pay with ARAF again</SubmitButton>
    </ActionForm>
  );
}
