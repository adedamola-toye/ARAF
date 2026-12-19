"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { CATEGORY_LABEL, CATEGORY_SITUATIONS, GREETING_CATEGORIES, GREETING_FIELDS, type GreetingCategory } from "@/lib/araf-team/greeting-template";
import { VOICES, VOICE_LABEL } from "@/lib/araf-team/voices";
import { importAction, occasionAction, saveMessageAction, toggleMessageAction } from "./actions";

const Reason = ({ id, err }: { id: string; err?: string }) => (
  <div className="field">
    <label htmlFor={id}>Reason for the change</label>
    <input id={id} name="reason" aria-invalid={!!err} placeholder="e.g. Approved by Head of Retail" />
    {err && <p className="err">{err}</p>}
  </div>
);

export interface MessageFormValues {
  code: string;
  category: GreetingCategory;
  content: string;
  roles: string[];
  voices: string[];
  situations: string[];
  priority: number;
  active: boolean;
}

export function MessageForm({ m, roles }: { m?: MessageFormValues; roles: { code: string; label: string }[] }) {
  const k = m?.code ?? "new";
  return (
    <ActionForm action={saveMessageAction} resetOnSuccess={!m}>
      {(st) => (
        <>
          <div className="field-row">
            <div className="field">
              <label htmlFor={`c-${k}`}>Code</label>
              <input id={`c-${k}`} name="code" defaultValue={m?.code} readOnly={!!m} placeholder="WM-001" aria-invalid={!!st.fields?.code} />
              {st.fields?.code && <p className="err">{st.fields.code}</p>}
            </div>
            <div className="field">
              <label htmlFor={`g-${k}`}>Category</label>
              <select id={`g-${k}`} name="category" defaultValue={m?.category ?? "GENERAL"}>
                {GREETING_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`p-${k}`}>Priority (1 is first)</label>
              <input id={`p-${k}`} name="priority" type="number" min={1} max={999} defaultValue={m?.priority ?? 100} aria-invalid={!!st.fields?.priority} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={`t-${k}`}>Message</label>
            <textarea id={`t-${k}`} name="content" rows={3} defaultValue={m?.content} aria-invalid={!!st.fields?.content} />
            {st.fields?.content && <p className="err">{st.fields.content}</p>}
            <p className="small muted">
              Placeholders: {Object.keys(GREETING_FIELDS).map((f) => `{${f}}`).join(" ")}. A message is only shown when each placeholder has a real value. Use full stops and commas, not dashes.
            </p>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor={`r-${k}`}>Roles (none selected: every role)</label>
              <select id={`r-${k}`} name="roles" multiple size={5} defaultValue={m?.roles ?? []}>
                {roles.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`v-${k}`}>Companions (none selected: all four)</label>
              <select id={`v-${k}`} name="voices" multiple size={4} defaultValue={m?.voices ?? []}>
                {VOICES.map((v) => (
                  <option key={v} value={v}>
                    {VOICE_LABEL[v]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`s-${k}`}>Situations (comma separated, optional)</label>
              <input id={`s-${k}`} name="situations" defaultValue={m?.situations.join(", ")} placeholder={Object.values(CATEGORY_SITUATIONS).flat().join(", ") + ", or an occasion code"} aria-invalid={!!st.fields?.situations} />
              {st.fields?.situations && <p className="err">{st.fields.situations}</p>}
            </div>
          </div>
          <label className="check">
            <input type="checkbox" name="active" defaultChecked={m?.active ?? false} /> Active
          </label>
          <Reason id={`re-${k}`} err={st.fields?.reason} />
          <div className="actions">
            <SubmitButton className="btn btn-primary">{m ? "Save new version" : "Add message"}</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function ToggleForm({ code, active }: { code: string; active: boolean }) {
  return (
    <ActionForm action={toggleMessageAction} resetOnSuccess>
      {(st) => (
        <div className="field-row">
          <input type="hidden" name="code" value={code} />
          <input type="hidden" name="active" value={active ? "false" : "true"} />
          <Reason id={`tr-${code}`} err={st.fields?.reason} />
          <div className="actions">
            <SubmitButton className={active ? "btn" : "btn btn-primary"}>{active ? "Turn off" : "Turn on"}</SubmitButton>
          </div>
        </div>
      )}
    </ActionForm>
  );
}

export function ImportForm() {
  return (
    <ActionForm action={importAction} resetOnSuccess>
      {(st) => (
        <>
          <div className="field">
            <label htmlFor="imp">Messages, one per line: CODE | CATEGORY | message | priority (optional)</label>
            <textarea id="imp" name="text" rows={8} aria-invalid={!!st.fields?.text} placeholder={"WM-001 | TIME | Good {timeOfDay}, {firstName}. Your workspace is ready. | 50\nWM-002 | RETURNED | Welcome back, {firstName}. {returnedCount} returned request needs your attention."} />
            {st.fields?.text && <p className="err" style={{ whiteSpace: "pre-line" }}>{st.fields.text}</p>}
            <p className="small muted">Categories: {GREETING_CATEGORIES.join(", ")}. Every line is checked first; nothing is saved unless all lines are valid.</p>
          </div>
          <label className="check">
            <input type="checkbox" name="activate" /> Turn them on straight away
          </label>
          <Reason id="imp-r" err={st.fields?.reason} />
          <div className="actions">
            <SubmitButton className="btn btn-primary">Import</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function OccasionForm() {
  return (
    <ActionForm action={occasionAction} resetOnSuccess>
      {(st) => (
        <>
          <div className="field-row">
            <div className="field">
              <label htmlFor="oc">Code</label>
              <input id="oc" name="code" placeholder="EID_FITR_2027" aria-invalid={!!st.fields?.code} />
              {st.fields?.code && <p className="err">{st.fields.code}</p>}
            </div>
            <div className="field">
              <label htmlFor="on">Name</label>
              <input id="on" name="name" placeholder="Eid al-Fitr" aria-invalid={!!st.fields?.name} />
            </div>
            <div className="field">
              <label htmlFor="ok">Kind</label>
              <select id="ok" name="kind" defaultValue="ISLAMIC">
                <option value="ISLAMIC">Islamic</option>
                <option value="NATIONAL">National</option>
                <option value="BANK">Bank</option>
              </select>
            </div>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="os">From</label>
              <input id="os" name="startsOn" type="date" aria-invalid={!!st.fields?.dates} />
            </div>
            <div className="field">
              <label htmlFor="oe">To</label>
              <input id="oe" name="endsOn" type="date" aria-invalid={!!st.fields?.dates} />
              {st.fields?.dates && <p className="err">{st.fields.dates}</p>}
            </div>
          </div>
          <div className="field">
            <label htmlFor="osrc">Confirmed by (approved calendar or verified local announcement)</label>
            <input id="osrc" name="source" aria-invalid={!!st.fields?.source} />
            {st.fields?.source && <p className="err">{st.fields.source}</p>}
          </div>
          <label className="check">
            <input type="checkbox" name="enabled" /> Show greetings for this occasion
          </label>
          <Reason id="o-r" err={st.fields?.reason} />
          <div className="actions">
            <SubmitButton className="btn btn-primary">Save occasion</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
