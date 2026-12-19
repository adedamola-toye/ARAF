"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { VOICES, VOICE_LABEL, type Voice } from "@/lib/araf-team/voices";
import { reassignAction, updateMemberAction } from "./actions";

export function MemberForm({ code, designation, voice, active, acceptsNew }: { code: string; designation: string; voice: Voice; active: boolean; acceptsNew: boolean }) {
  return (
    <ActionForm action={updateMemberAction} resetOnSuccess={false}>
      {(st) => (
        <>
          <input type="hidden" name="code" value={code} />
          <div className="field">
            <label htmlFor={`d-${code}`}>Designation</label>
            <input id={`d-${code}`} name="designation" defaultValue={designation} aria-invalid={!!st.fields?.designation} />
            {st.fields?.designation && <p className="err">{st.fields.designation}</p>}
          </div>
          <div className="field">
            <label htmlFor={`v-${code}`}>Voice</label>
            <select id={`v-${code}`} name="voice" defaultValue={voice}>
              {VOICES.map((v) => (
                <option key={v} value={v}>
                  {VOICE_LABEL[v]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`n-${code}`}>New people</label>
            <select id={`n-${code}`} name="acceptsNew" defaultValue={acceptsNew ? "true" : "false"}>
              <option value="true">Taking new people</option>
              <option value="false">Not taking new people</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor={`a-${code}`}>Shown on ARAF</label>
            <select id={`a-${code}`} name="active" defaultValue={active ? "true" : "false"}>
              <option value="true">Active</option>
              <option value="false">Retired (their people move on next sign-in)</option>
            </select>
            {st.fields?.active && <p className="err">{st.fields.active}</p>}
          </div>
          <div className="field">
            <label htmlFor={`r-${code}`}>Reason for the change</label>
            <input id={`r-${code}`} name="reason" aria-invalid={!!st.fields?.reason} placeholder="e.g. Confirmed by Head of Retail" />
            {st.fields?.reason && <p className="err">{st.fields.reason}</p>}
          </div>
          <div className="actions">
            <SubmitButton className="btn">Save</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ReassignForm({ staffId, current, options }: { staffId: string; current: string | null; options: { code: string; name: string }[] }) {
  return (
    <ActionForm action={reassignAction} resetOnSuccess className="reassign">
      {(st) => (
        <div className="field-row">
          <input type="hidden" name="staffId" value={staffId} />
          <div className="field">
            <label htmlFor={`m-${staffId}`}>Move to</label>
            <select id={`m-${staffId}`} name="member" defaultValue="">
              <option value="" disabled>
                Choose
              </option>
              {options
                .filter((o) => o.code !== current)
                .map((o) => (
                  <option key={o.code} value={o.code}>
                    {o.name}
                  </option>
                ))}
            </select>
            {st.fields?.member && <p className="err">{st.fields.member}</p>}
          </div>
          <div className="field">
            <label htmlFor={`rr-${staffId}`}>Reason</label>
            <input id={`rr-${staffId}`} name="reason" aria-invalid={!!st.fields?.reason} />
            {st.fields?.reason && <p className="err">{st.fields.reason}</p>}
          </div>
          <div className="actions">
            <SubmitButton className="btn">Move</SubmitButton>
          </div>
        </div>
      )}
    </ActionForm>
  );
}
