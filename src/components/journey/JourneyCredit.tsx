"use client";
/**
 * Credit check, as agreed (j07): name, BVN and phone come from the saved request; the RM adds the date of birth and
 * gender and records the customer's consent. The result shows beside the form. The check itself is the existing
 * ARAF credit check action; nothing here changes its rules.
 */
import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ShieldCheck } from "lucide-react";
import s from "./screens.module.css";

export interface JourneyCreditPerson {
  key: string;
  label: string;
  bvnLast4: string | null;
  firstName: string;
  lastName: string;
  phone: string;
  current: boolean;
  needsReason: boolean;
  result: { status: string; score: number | null; outcome: string | null; validUntil: string | null; error: string | null } | null;
}

type State = { ok?: boolean; error?: string | null; message?: string | null };

function Person({ p, applicationId, action, single }: { p: JourneyCreditPerson; applicationId: string; action: (prev: State, fd: FormData) => Promise<State>; single: boolean }) {
  const router = useRouter();
  const [state, run, pending] = useActionState(action, {});
  const [gender, setGender] = useState("");
  const [consent, setConsent] = useState(false);
  useEffect(() => {
    if (state.ok) router.refresh();
  }, [state, router]);
  const r = p.result;
  const tone = !r || r.status !== "COMPLETED" ? s.resultWait : r.outcome === "PASS" ? "" : r.outcome === "FAIR" ? s.resultFair : s.resultFail;
  const ask = !p.current && !p.needsReason;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: 16, marginTop: 22 }}>
      <form action={run} className={`${s.fx} ${s.fx1}`} style={{ margin: 0, alignContent: "start" }}>
        {!single && <p className={s.subTitle}>{p.label}</p>}
        <input type="hidden" name="applicationId" value={applicationId} />
        <input type="hidden" name="personKey" value={p.key} />
        {ask ? (
          <>
            {p.firstName && p.lastName ? (
              <>
                <input type="hidden" name="firstName" value={p.firstName} />
                <input type="hidden" name="lastName" value={p.lastName} />
              </>
            ) : (
              <div className={s.fx2} style={{ display: "grid", gap: 14 }}>
                <div className={s.fl}>
                  <label htmlFor={`fn-${p.key}`}>First name (as on the BVN)</label>
                  <input id={`fn-${p.key}`} name="firstName" defaultValue={p.firstName} required autoComplete="off" />
                </div>
                <div className={s.fl}>
                  <label htmlFor={`ln-${p.key}`}>Last name</label>
                  <input id={`ln-${p.key}`} name="lastName" defaultValue={p.lastName} required autoComplete="off" />
                </div>
              </div>
            )}
            <div className={s.fl}>
              <label htmlFor={`dob-${p.key}`}>Date of birth</label>
              <input id={`dob-${p.key}`} name="dateOfBirth" type="date" required />
            </div>
            <div className={s.fl}>
              <label id={`g-${p.key}`}>Gender (as on the BVN)</label>
              <div className={s.chips} role="radiogroup" aria-labelledby={`g-${p.key}`}>
                {[
                  ["female", "Female"],
                  ["male", "Male"],
                ].map(([v, l]) => (
                  <label key={v} className={`${s.chip} ${gender === v ? s.chipOn : ""}`} style={{ position: "relative" }}>
                    <input type="radio" name="gender" value={v} checked={gender === v} onChange={() => setGender(v)} required />
                    {l}
                  </label>
                ))}
              </div>
            </div>
            {p.phone ? (
              <input type="hidden" name="phone" value={p.phone} />
            ) : (
              <div className={s.fl}>
                <label htmlFor={`ph-${p.key}`}>Phone number</label>
                <input id={`ph-${p.key}`} name="phone" type="tel" required autoComplete="off" />
              </div>
            )}
            <label className={s.ck}>
              <input type="checkbox" name="consent" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
              <strong>The customer consents to a credit check</strong>
            </label>
            {state.error && (
              <p className={s.err} role="alert">
                {state.error}
              </p>
            )}
            <div>
              <button type="submit" className={`${s.chip} ${s.chipOn}`} disabled={pending || !consent || !gender}>
                <ShieldCheck size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
                {pending ? "Checking…" : "Run the credit check"}
              </button>
            </div>
          </>
        ) : (
          <p className={s.qs}>
            {p.label}
            {p.bvnLast4 ? ` · BVN ••• ${p.bvnLast4}` : ""}. {p.current ? "The check is done and saved with the request." : "Give your reason below so the request can be submitted."}
          </p>
        )}
      </form>
      <div className={`${s.result} ${tone}`} role="status">
        <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: ".08em" }}>RESULT</div>
        {r && r.status === "COMPLETED" && r.score !== null ? (
          <>
            <div className={s.score}>{r.score}</div>
            <span className={`${s.badge} ${r.outcome === "PASS" ? s.bMint : r.outcome === "FAIR" ? s.bAmber : s.bRed}`} style={{ background: "#fff", marginTop: 10 }}>
              {r.outcome === "PASS" && <Check aria-hidden="true" />}
              {r.outcome === "PASS" ? "Pass" : r.outcome === "FAIR" ? "Fair" : "Fail"}
              {r.validUntil ? ` · valid until ${r.validUntil}` : ""}
            </span>
          </>
        ) : r && r.status !== "COMPLETED" ? (
          <p className={s.qs}>The credit check could not be completed: {r.error ?? "the service is unavailable"}. Try again shortly.</p>
        ) : (
          <p className={s.qs}>Run the check to see the result here.</p>
        )}
      </div>
    </div>
  );
}

export function JourneyCredit({ applicationId, persons, action, eye, children }: { applicationId: string; persons: JourneyCreditPerson[]; action: (prev: State, fd: FormData) => Promise<State>; eye: string; children?: React.ReactNode }) {
  return (
    <>
      <div className={s.head}>
        <div>
          <div className={s.eye}>{eye}</div>
          <h1 className={s.q}>ARAF credit check</h1>
        </div>
      </div>
      {persons.length === 0 && <p className={s.qs}>Add the customer&apos;s BVN on the details screen first.</p>}
      {persons.map((p) => (
        <Person key={p.key} p={p} applicationId={applicationId} action={action} single={persons.length === 1} />
      ))}
      {children}
    </>
  );
}
