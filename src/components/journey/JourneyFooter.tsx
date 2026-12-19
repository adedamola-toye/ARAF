"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { JOURNEY_FAIL_EVENT, JOURNEY_GO_EVENT, JOURNEY_SUBMIT_EVENT, type JourneyGo } from "@/lib/journey/events";
import s from "./journey.module.css";

/** Saves the request form (when the step has one) before moving, so nothing typed is lost between screens. */
export function useJourneyGo() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const fail = () => setBusy(null);
    window.addEventListener(JOURNEY_FAIL_EVENT, fail);
    return () => window.removeEventListener(JOURNEY_FAIL_EVENT, fail);
  }, []);
  const go = (href: string) => {
    setBusy(href);
    if (document.getElementById("retail-form")) window.dispatchEvent(new CustomEvent<JourneyGo>(JOURNEY_GO_EVENT, { detail: { href } }));
    else router.push(href);
  };
  return { go, busy };
}

export function JourneyFooter({ backHref, nextHref, nextLabel = "Continue", note, nextDisabled = false, children }: { backHref: string | null; nextHref: string | null; nextLabel?: string; note?: string; nextDisabled?: boolean; children?: React.ReactNode }) {
  const { go, busy } = useJourneyGo();
  return (
    <div className={s.foot}>
      <div className={s.footLeft}>
        {backHref && (
          <button type="button" className={s.ghost} onClick={() => go(backHref)} disabled={!!busy}>
            <ArrowLeft className="icon" aria-hidden="true" /> Back
          </button>
        )}
        {note && <span className={s.note}>{note}</span>}
      </div>
      {children}
      {nextHref && (
        <button type="button" className={s.gold} onClick={() => go(nextHref)} disabled={!!busy || nextDisabled} data-araf-guide="journey-continue">
          {busy === nextHref ? "Saving…" : nextLabel} <ArrowRight className="icon" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function SaveAndClose({ href }: { href: string }) {
  const { go, busy } = useJourneyGo();
  return (
    <button type="button" className={s.exit} onClick={() => go(href)} disabled={!!busy}>
      {busy === href ? "Saving…" : "Save and close"}{" "}
      <b>
        <X aria-hidden="true" />
      </b>
    </button>
  );
}

/** "Submit for approval": the request form saves and submits itself (the same action as the full form). */
export function JourneySubmit({ label, disabled }: { label: string; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const fail = () => setBusy(false);
    window.addEventListener(JOURNEY_FAIL_EVENT, fail);
    return () => window.removeEventListener(JOURNEY_FAIL_EVENT, fail);
  }, []);
  return (
    <button
      type="button"
      className={s.gold}
      disabled={disabled || busy}
      onClick={() => {
        setBusy(true);
        window.dispatchEvent(new Event(JOURNEY_SUBMIT_EVENT));
      }}
    >
      {busy ? "Submitting…" : label} <ArrowRight className="icon" aria-hidden="true" />
    </button>
  );
}
