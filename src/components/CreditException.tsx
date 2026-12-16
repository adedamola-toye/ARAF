"use client";
import { useState } from "react";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import { ActionForm, SubmitButton } from "./forms";

export interface ExceptionView {
  status: string;
  rmReason: string;
  raisedBy: string | null;
  raisedAt: string;
  failed: { person: string; score: number | null; checkedAt: string; outcome?: string }[];
  tl: { name: string | null; at: string | null; recommendation: string | null; remarks: string | null };
  uh: { name: string | null; at: string | null; recommendation: string | null; remarks: string | null };
  dh: { name: string | null; at: string | null; recommendation: string | null; remarks: string | null };
}

const REC: Record<string, string> = { PROCEED: "Concurs: proceed with the review", RETURN: "Does not concur: return to the RM", DECLINE: "Does not concur: decline" };
const STATUS: Record<string, string> = {
  PENDING_REVIEW: "Credit Score Exception — Pending Review",
  APPROVED: "Credit Score Exception — Approved through the workflow",
  DECLINED: "Credit Score Exception — Declined",
  WITHDRAWN: "Credit Score Exception — Withdrawn",
  SUPERSEDED: "Credit Score Exception — Superseded by a later check",
};
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

/** RM: Fair or Fail result with Proceed with Reason (before submission). */
export function ProceedWithReason({ applicationId, failed, existingReason, action }: { applicationId: string; failed: { person: string; score: number | null; outcome?: string }[]; existingReason: string | null; action: (p: object, fd: FormData) => Promise<object> }) {
  const [open, setOpen] = useState(!!existingReason);
  const anyFail = failed.some((f) => f.outcome !== "FAIR");
  return (
    <section className="card credit-exception" aria-labelledby="ce-h">
      <h2 id="ce-h">
        <ShieldAlert className="icon" aria-hidden="true" /> {anyFail ? "Credit check Fail: give your reason" : "Credit check Fair: give your justification"}
      </h2>
      <p style={{ marginTop: 0 }}>
        The credit check returned{failed.length ? ` ${failed.map((f) => `${f.outcome === "FAIR" ? "Fair" : "Fail"} for ${f.person} (Credit score ${f.score ?? "not returned"})`).join("; ")}` : " a result below Pass"}.{" "}
        {anyFail ? (
          <>
            Give your reason to submit the request. <strong>Each reviewer must concur with your reason</strong> before the request moves forward; a reviewer who does not concur can only return or decline it.
          </>
        ) : (
          <>Give your justification to submit the request. The reviewers will see it with the credit check result.</>
        )}
      </p>
      {existingReason && (
        <p className="small">
          <span className="badge badge-warn">Recorded</span> Your {anyFail ? "reason" : "justification"}: “{existingReason}”
        </p>
      )}
      {!open ? (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
          Proceed with Reason
        </button>
      ) : (
        <ActionForm action={action as never}>
          <input type="hidden" name="applicationId" value={applicationId} />
          <div className="field">
            <label htmlFor="ce-reason">{anyFail ? "Reason for proceeding despite the credit check Fail result" : "Justification for the credit check Fair result"}</label>
            <textarea id="ce-reason" name="exceptionReason" rows={4} required minLength={20} defaultValue={existingReason ?? ""} placeholder="Explain the customer's circumstances and why the request merits review (e.g. verified recent income, settled obligations)." />
            <span className="hint">{anyFail ? "Recorded against the credit check result, which is kept unchanged. The Team Lead and Unit Head will each decide whether they concur." : "Recorded against the credit check result, which is kept unchanged. The reviewers will see it."}</span>
          </div>
          <div>
            <SubmitButton>{existingReason ? "Update justification" : "Save justification and continue"}</SubmitButton>
          </div>
        </ActionForm>
      )}
    </section>
  );
}

/** Reviewer banner (Team Lead, Unit Head and everyone after): the exception stays visible throughout. */
export function ExceptionBanner({ e, heading }: { e: ExceptionView; heading: string }) {
  return (
    <section className="credit-exception-banner" role="alert" aria-labelledby="ceb-h">
      <h2 id="ceb-h">
        <AlertTriangle className="icon" aria-hidden="true" /> {heading}
      </h2>
      <p className="small" style={{ margin: "0 0 8px" }}>
        <strong>{STATUS[e.status] ?? e.status}</strong> · Proceeding does not constitute credit approval and bypasses no approval, document or disbursement control.
      </p>
      <dl className="ce-grid">
        <div>
          <dt>Original credit check result</dt>
          <dd>{e.failed.map((f) => `${f.person}: Credit score ${f.score ?? "not returned"} (${f.outcome === "FAIR" ? "Fair" : "Fail, low score"}), ${when(f.checkedAt)}`).join("; ")}</dd>
        </div>
        <div>
          <dt>RM&apos;s justification</dt>
          <dd>
            “{e.rmReason}” <span className="muted">— {e.raisedBy}, {when(e.raisedAt)}</span>
          </dd>
        </div>
        {(["tl", "uh", "dh"] as const).map((k) =>
          e[k].at ? (
            <div key={k}>
              <dt>{k === "tl" ? "Team Lead" : k === "uh" ? "Unit Head" : "Divisional Head"} concurrence</dt>
              <dd>
                {e[k].name}, {when(e[k].at)} · {REC[e[k].recommendation ?? ""] ?? ""} · “{e[k].remarks}”
              </dd>
            </div>
          ) : null,
        )}
      </dl>
    </section>
  );
}

/** The assigned reviewer's concurrence decision (required before their decision is accepted). */
export function ExceptionAckForm({ applicationId, action }: { applicationId: string; action: (p: object, fd: FormData) => Promise<object> }) {
  return (
    <ActionForm action={action as never} className="stack ce-ack">
      <input type="hidden" name="applicationId" value={applicationId} />
      <label className="check">
        <input type="checkbox" name="exceptionAcknowledged" required />
        <span>I have read the credit check result and the RM&apos;s reason, and I understand this request can move forward only if I concur.</span>
      </label>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="ce-rec">Do you concur with the RM&apos;s reason?</label>
          <select id="ce-rec" name="exceptionRecommendation" required defaultValue="">
            <option value="" disabled>
              Choose…
            </option>
            <option value="PROCEED">I concur: proceed with the review</option>
            <option value="RETURN">I do not concur: return to the RM</option>
            <option value="DECLINE">I do not concur: decline</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="ce-rem">Your remarks</label>
          <textarea id="ce-rem" name="exceptionRemarks" rows={2} required minLength={10} />
        </div>
      </div>
      <div>
        <SubmitButton>Record my concurrence decision</SubmitButton>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Then record your decision below. If you do not concur, the request can only be returned or declined.</p>
    </ActionForm>
  );
}
