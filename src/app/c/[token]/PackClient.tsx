"use client";
import { useActionState, useRef } from "react";
import { customerSubmitAction, customerUploadAction, type CustomerActionState } from "./actions";
import css from "./pack.module.css";

export function UploadSigned({ token, kind, label, done }: { token: string; kind: string; label: string; done: boolean }) {
  const [st, action, pending] = useActionState<CustomerActionState, FormData>(customerUploadAction, {});
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form ref={ref} action={action} className={css.upload}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="kind" value={kind} />
      <label className={css.fileBtn}>
        <input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" aria-label={`Signed ${label}`} onChange={() => ref.current?.requestSubmit()} disabled={pending} />
        <span>{pending ? "Uploading…" : done ? "Replace signed copy" : "Upload signed copy"}</span>
      </label>
      {st.error && (
        <p className={css.err} role="alert">
          {st.error}
        </p>
      )}
    </form>
  );
}

export function SubmitPack({ token, ready }: { token: string; ready: boolean }) {
  const [st, action, pending] = useActionState<CustomerActionState, FormData>(customerSubmitAction, {});
  return (
    <form action={action} className={css.submitRow}>
      <input type="hidden" name="token" value={token} />
      <button className={css.submit} disabled={!ready || pending}>
        {pending ? "Submitting…" : "Submit signed documents"}
      </button>
      {!ready && <p className={css.hint}>Upload a signed copy of every document to submit.</p>}
      {st.error && (
        <p className={css.err} role="alert">
          {st.error}
        </p>
      )}
    </form>
  );
}
