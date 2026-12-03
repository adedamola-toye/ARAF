"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { switchAction } from "./actions";

/** `approval`: the Bank-approval statement the Super Admin must confirm (with a reference) to turn this switch on. */
export function SwitchForm({ k, enabled, approval }: { k: string; enabled: boolean; approval?: string }) {
  const askApproval = !enabled && !!approval;
  return (
    <ActionForm action={switchAction} resetOnSuccess>
      {(st) => (
        <>
          <input type="hidden" name="key" value={k} />
          <input type="hidden" name="enabled" value={enabled ? "false" : "true"} />
          <div className="field">
            <label htmlFor={`r-${k}`}>Reason for changing it</label>
            <input id={`r-${k}`} name="reason" aria-invalid={!!st.fields?.reason} placeholder="e.g. Approved by Head of Retail, memo 12/2026" />
            {st.fields?.reason && <p className="err">{st.fields.reason}</p>}
          </div>
          {askApproval && (
            <>
              <div className="field">
                <label htmlFor={`ref-${k}`}>Bank approval reference</label>
                <input id={`ref-${k}`} name="reference" aria-invalid={!!st.fields?.reference} placeholder="e.g. Risk committee memo RC/2026/041" />
                {st.fields?.reference && <p className="err">{st.fields.reference}</p>}
              </div>
              <div className="field">
                <label className="check">
                  <input type="checkbox" name="confirmed" aria-invalid={!!st.fields?.confirmed} /> I confirm: {approval}
                </label>
                {st.fields?.confirmed && <p className="err">{st.fields.confirmed}</p>}
              </div>
            </>
          )}
          <div>
            <SubmitButton className={enabled ? "btn" : "btn btn-primary"}>{enabled ? "Turn OFF" : "Turn ON"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
