"use client";
import { ActionForm, SubmitButton } from "@/components/forms";
import { addRecipientAction, removeRecipientAction, sendTestAction, setLineTargetAction, setScheduleAction, setUnitHeadLineAction } from "./actions";
import css from "./distribution.module.css";

export function AddRecipientForm({ report, line, label, compact = false }: { report: "EXECUTIVE" | "REGIONAL"; line?: string; label: string; compact?: boolean }) {
  const id = `${report}-${line ?? "x"}`;
  return (
    <ActionForm action={addRecipientAction} className="stack" resetOnSuccess>
      <input type="hidden" name="report" value={report} />
      {line ? <input type="hidden" name="line" value={line} /> : null}
      <div className={`${css.add} ${compact ? css.addCompact : ""}`}>
        <div>
          <label htmlFor={`em-${id}`}>Add an @altbank.ng email</label>
          <input id={`em-${id}`} name="email" type="email" inputMode="email" autoComplete="off" placeholder="name@altbank.ng" pattern="^[^@\s]+@[Aa][Ll][Tt][Bb][Aa][Nn][Kk]\.[Nn][Gg]$" title="Only @altbank.ng addresses" required />
        </div>
        <div>
          <label htmlFor={`re-${id}`}>Reason</label>
          <input id={`re-${id}`} name="reason" placeholder={report === "EXECUTIVE" ? "e.g. Member of the executive team" : "e.g. Regional lead"} minLength={3} required />
        </div>
        <SubmitButton className="btn btn-primary">{compact ? "Add" : `Add to ${label}`}</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function RemoveRecipientForm({ id, email }: { id: string; email: string }) {
  return (
    <details className={css.remove}>
      <summary>Remove</summary>
      <ActionForm action={removeRecipientAction} className="stack">
        <input type="hidden" name="id" value={id} />
        <div className={css.inline}>
          <input name="reason" aria-label={`Reason for removing ${email}`} placeholder="Reason for removing" minLength={3} required />
          <SubmitButton className="btn btn-danger" confirm={`Stop sending reports to ${email}?`}>
            Remove
          </SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}

export function UnitHeadLineForm({ staffId, name, current, lines }: { staffId: string; name: string; current: string | null; lines: { value: string; label: string }[] }) {
  return (
    <ActionForm action={setUnitHeadLineAction} className="stack">
      <input type="hidden" name="staffId" value={staffId} />
      <div className={css.inline}>
        <select name="line" defaultValue={current ?? ""} aria-label={`Sales-line report for ${name}`} style={{ maxWidth: 220 }}>
          <option value="">No sales-line report</option>
          {lines.map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
        <input name="reason" aria-label={`Reason for ${name}`} placeholder="Reason" minLength={3} required style={{ maxWidth: 220 }} />
        <SubmitButton className="btn">Save</SubmitButton>
      </div>
    </ActionForm>
  );
}

export function TargetForm({ line, label, year, current }: { line: string; label: string; year: number; current: string }) {
  return (
    <details className={css.remove}>
      <summary style={{ color: "inherit" }}>Change</summary>
      <ActionForm action={setLineTargetAction} className="stack">
        <input type="hidden" name="line" value={line} />
        <input type="hidden" name="year" value={year} />
        <div className={css.inline}>
          <input name="amount" aria-label={`${label} ${year} annual target`} placeholder={current || "e.g. 60bn"} required style={{ maxWidth: 160 }} />
          <input name="reason" aria-label="Reason" placeholder="Reason" minLength={3} required style={{ maxWidth: 200 }} />
          <SubmitButton className="btn btn-primary">Save</SubmitButton>
        </div>
      </ActionForm>
    </details>
  );
}

export function ScheduleSwitch({ kind, enabled, title, when }: { kind: "DAILY" | "WEEKLY"; enabled: boolean; title: string; when: string }) {
  return (
    <div className={`${css.switch} ${enabled ? css.on : ""}`}>
      <div>
        <b>{title}</b>
        <span>
          {when} · {enabled ? "On" : "Off"}
        </span>
      </div>
      <ActionForm action={setScheduleAction} className="row">
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="enabled" value={enabled ? "false" : "true"} />
        <SubmitButton className={enabled ? "btn" : "btn btn-primary"} confirm={enabled ? `Stop sending the ${title.toLowerCase()}?` : undefined}>
          {enabled ? "Switch off" : "Switch on"}
        </SubmitButton>
      </ActionForm>
    </div>
  );
}

export function TestForm({ audiences }: { audiences: { value: string; label: string }[] }) {
  return (
    <ActionForm action={sendTestAction} className="stack">
      <div className={css.add} style={{ borderTop: 0, paddingTop: 0 }}>
        <div>
          <label htmlFor="t-aud">Report</label>
          <select id="t-aud" name="audience">
            {audiences.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="t-kind">Edition</label>
          <select id="t-kind" name="kind" defaultValue="WEEKLY">
            <option value="WEEKLY">Weekly (last completed week)</option>
            <option value="DAILY">Daily (last business day)</option>
          </select>
        </div>
        <SubmitButton className="btn">Send a test to me</SubmitButton>
      </div>
    </ActionForm>
  );
}
