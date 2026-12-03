"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { saveInsuranceSettingsAction } from "./actions";

export type InsuranceFormValues = Record<"totalPercent" | "partnerPercent" | "collectionsAccountNo" | "collectionsAccountName" | "partnerAccountName" | "partnerBank" | "partnerAccountNo" | "remainderAccountNo" | "narrationPrefix", string>;

const GROUPS: { title: string; fields: [keyof InsuranceFormValues, string, string?][] }[] = [
  { title: "Amounts", fields: [["totalPercent", "Debit from the customer (% of the approved amount)", "e.g. 1"], ["partnerPercent", "Share transferred to the insurance partner (%)", "e.g. 0.5 — the rest goes to the remaining-balance account"]] },
  { title: "Collections account", fields: [["collectionsAccountNo", "Account number"], ["collectionsAccountName", "Account name"]] },
  { title: "Insurance partner", fields: [["partnerAccountName", "Account name"], ["partnerBank", "Bank"], ["partnerAccountNo", "Account number"]] },
  { title: "Remaining balance", fields: [["remainderAccountNo", "Account number (mandatory transfer)"], ["narrationPrefix", "Narration (the customer's name is added after it)", "e.g. Takaful ifo"]] },
];

export function InsuranceSettingsForm({ v, enabled }: { v: InsuranceFormValues; enabled: boolean }) {
  return (
    <ActionForm action={saveInsuranceSettingsAction} className="stack">
      {(st) => (
        <>
          <label className="row" style={{ gap: 8, alignItems: "center" }}>
            <input type="checkbox" name="enabled" defaultChecked={enabled} />
            <span>
              <strong>Show the insurance instruction after final approval</strong>
              <span className="small muted" style={{ display: "block" }}>When off, initiators get no insurance prompt and the insurance confirmation is not required.</span>
            </span>
          </label>
          {GROUPS.map((g) => (
            <fieldset key={g.title} className="ins-fieldset">
              <legend>{g.title}</legend>
              <div className="grid-2">
                {g.fields.map(([k, label, hint]) => (
                  <div key={k} className="field">
                    <label htmlFor={`ins-${k}`}>{label}</label>
                    <input id={`ins-${k}`} name={k} defaultValue={v[k]} required inputMode={k.endsWith("Percent") ? "decimal" : undefined} />
                    {hint && <span className="hint">{hint}</span>}
                    {st.fields?.[k] && <span className="err">{st.fields[k]}</span>}
                  </div>
                ))}
              </div>
            </fieldset>
          ))}
          <div className="field">
            <label htmlFor="ins-reason">Reason for the change</label>
            <input id="ins-reason" name="reason" required minLength={20} />
            {st.fields?.reason && <span className="err">{st.fields.reason}</span>}
          </div>
          <div>
            <SubmitButton className="btn btn-dark">Save insurance settings</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
