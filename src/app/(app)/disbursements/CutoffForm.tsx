"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { cutoffAction } from "./actions";

/** Super Admin: change the disbursement cutoff (Lagos time), with a reason. */
export function CutoffForm({ current }: { current: string }) {
  return (
    <details className="cutoff-edit">
      <summary className="small">Change the cutoff</summary>
      <ActionForm action={cutoffAction} resetOnSuccess>
        {(st) => (
          <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }}>
            <div className="field">
              <label htmlFor="cutoff">Cutoff (Lagos, 24-hour)</label>
              <input id="cutoff" name="cutoff" type="time" defaultValue={current} aria-invalid={!!st.fields?.cutoff} />
              {st.fields?.cutoff && <p className="err">{st.fields.cutoff}</p>}
            </div>
            <div className="field" style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor="cutoff-reason">Reason</label>
              <input id="cutoff-reason" name="reason" aria-invalid={!!st.fields?.reason} placeholder="e.g. Operations memo OPS/2026/12" />
              {st.fields?.reason && <p className="err">{st.fields.reason}</p>}
            </div>
            <SubmitButton className="btn">Save</SubmitButton>
          </div>
        )}
      </ActionForm>
    </details>
  );
}
