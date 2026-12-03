"use client";
import { useActionState, useRef } from "react";
import type { ActionState } from "../../../_lib/action";
import { setClosingConfirmationAction } from "./closing-actions";

export interface ConfirmationItem {
  code: string;
  label: string;
  text: string;
  required: boolean;
  by: string | null;
  at: string | null;
}

function Tick({ applicationId, item, canEdit }: { applicationId: string; item: ConfirmationItem; canEdit: boolean }) {
  const [st, action, pending] = useActionState<ActionState, FormData>(setClosingConfirmationAction, { ok: false } as ActionState);
  const form = useRef<HTMLFormElement>(null);
  const done = !!item.by;
  return (
    <li className={`confirm-tick${done ? " is-done" : ""}`}>
      <form ref={form} action={action}>
        <input type="hidden" name="applicationId" value={applicationId} />
        <input type="hidden" name="code" value={item.code} />
        <input type="hidden" name="confirmed" value={done ? "0" : "1"} />
        <label>
          <input type="checkbox" checked={done} disabled={!canEdit || pending} onChange={() => form.current?.requestSubmit()} aria-describedby={`ct-${item.code}`} />
          <span>
            <strong>{item.label}</strong>
            {!item.required && <span className="muted"> (optional)</span>}
            <span id={`ct-${item.code}`} className="small muted" style={{ display: "block" }}>
              {done ? `Confirmed by ${item.by}${item.at ? `, ${item.at}` : ""}` : item.text}
            </span>
          </span>
        </label>
        {!st.ok && (st.error || st.message) && (
          <span className="err small" role="alert">
            {st.error ?? st.message}
          </span>
        )}
      </form>
    </li>
  );
}

/** Closing-pack confirmations the initiator ticks: recorded with name and time, counted before disbursement. */
export function ClosingConfirmations({ applicationId, items, canEdit, title = "Confirmations" }: { applicationId: string; items: ConfirmationItem[]; canEdit: boolean; title?: string | null }) {
  if (!items.length) return null;
  return (
    <>
      {title && <h3 style={{ margin: "14px 0 6px", fontSize: 14 }}>{title}</h3>}
      <ul className="confirm-list">
        {items.map((i) => (
          <Tick key={i.code} applicationId={applicationId} item={i} canEdit={canEdit} />
        ))}
      </ul>
    </>
  );
}
