"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { saveIndicinaAction, testIndicinaAction } from "./actions";

export function IndicinaCredentialsForm({ v }: { v: { clientId: string; baseUrl: string; spoolApplicationId: string; hasSecret: boolean } }) {
  return (
    <ActionForm action={saveIndicinaAction} resetOnSuccess={false}>
      {(st) => (
        <>
          <div className="field">
            <label htmlFor="clientId">Client ID</label>
            <input id="clientId" name="clientId" defaultValue={v.clientId} autoComplete="off" spellCheck={false} aria-invalid={!!st.fields?.clientId} />
            <p className="small muted">Decide dashboard → Settings → API settings.</p>
            {st.fields?.clientId && <p className="err">{st.fields.clientId}</p>}
          </div>
          <div className="field">
            <label htmlFor="clientSecret">Client Secret</label>
            <input
              id="clientSecret"
              name="clientSecret"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              placeholder={v.hasSecret ? "Saved: leave blank to keep it" : "Paste the Client Secret"}
              aria-invalid={!!st.fields?.clientSecret}
            />
            <p className="small muted">Stored encrypted and never shown again.</p>
            {st.fields?.clientSecret && <p className="err">{st.fields.clientSecret}</p>}
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="baseUrl">API base URL</label>
              <input id="baseUrl" name="baseUrl" defaultValue={v.baseUrl} spellCheck={false} aria-invalid={!!st.fields?.baseUrl} />
              <p className="small muted">Only change this if Indicina gives you a different address.</p>
              {st.fields?.baseUrl && <p className="err">{st.fields.baseUrl}</p>}
            </div>
            <div className="field">
              <label htmlFor="spoolApplicationId">Spool application ID</label>
              <input id="spoolApplicationId" name="spoolApplicationId" defaultValue={v.spoolApplicationId} spellCheck={false} aria-invalid={!!st.fields?.spoolApplicationId} />
              <p className="small muted">The Spool application set up for ARAF, with CAC, TIN, BVN identity (no OTP) and credit bureau switched on.</p>
              {st.fields?.spoolApplicationId && <p className="err">{st.fields.spoolApplicationId}</p>}
            </div>
          </div>
          <div className="field">
            <label htmlFor="reason">Reason</label>
            <input id="reason" name="reason" placeholder="e.g. Sandbox credentials issued by Indicina" aria-invalid={!!st.fields?.reason} />
            {st.fields?.reason && <p className="err">{st.fields.reason}</p>}
          </div>
          <div>
            <SubmitButton>Save connection</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function IndicinaTestSignIn({ disabled }: { disabled: boolean }) {
  return (
    <ActionForm action={testIndicinaAction}>
      <p className="small muted" style={{ margin: 0 }}>
        Requests an access token only. No check is run and nothing is charged.
      </p>
      <div>
        <SubmitButton className="btn" disabled={disabled}>
          Test sign-in
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
