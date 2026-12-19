"use client";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { startTour, TOUR_STATE_EVENT } from "./Onboarding";
import { companionEventAction } from "@/app/(app)/companion-actions";
import { onboardingEventAction } from "@/app/(app)/help/actions";
import { ITEM_HINT, MODE_HINT, VOICE_LABEL, type Voice } from "@/lib/araf-team/voices";
import s from "./ArafCompanion.module.css";

export interface CompanionView {
  code: string;
  name: string;
  designation: string;
  avatar: string;
  portrait: string;
  voice: Voice;
}
export interface TeamView {
  code: string;
  name: string;
  designation: string;
  avatar: string;
}
export interface GreetingView {
  headline: string;
  text: string;
  followUp: string | null;
}
export interface BriefingView {
  key: string;
  count: number;
  label: string;
  href: string;
  tone: "action" | "info";
}
type Mode = "ASK" | "SHOW" | "GUIDE";
type Mood = "attention" | "clear" | "guiding" | "cheer";

const MOOD_LABEL: Record<Mood, string> = { attention: "Needs you", clear: "All clear", guiding: "Guiding you", cheer: "Nice work" };
const MODES: { mode: Mode; label: string }[] = [
  { mode: "ASK", label: "Ask me" },
  { mode: "SHOW", label: "Show me" },
  { mode: "GUIDE", label: "Guide me through it" },
];
const firstOf = (n: string) => n.split(/\s+/)[0];

/**
 * The ARAF Team companion: a first-time welcome that introduces the team, a once-a-day briefing and a small
 * companion in the corner. It only guides and links. It never submits, approves, declines or changes anything.
 */
export function ArafCompanion(props: {
  companion: CompanionView;
  team: TeamView[];
  firstName: string;
  greeting: GreetingView;
  role: string | null;
  roleLabel: string | null;
  newToAraf: boolean;
  showWelcome: boolean;
  showBriefing: boolean;
  items: BriefingView[];
  oldestDays: number | null;
  mode: Mode;
  minimised: boolean;
}) {
  const { companion: c, items } = props;
  const first = firstOf(c.name);
  const welcome = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>(props.mode);
  const [min, setMin] = useState(props.minimised);
  const [guiding, setGuiding] = useState(false);
  const [cheer, setCheer] = useState(false);
  const [hidden, setHidden] = useState(false);
  const actionCount = items.filter((i) => i.tone === "action").reduce((n, i) => n + i.count, 0);
  const mood: Mood = guiding ? "guiding" : cheer ? "cheer" : actionCount > 0 ? "attention" : "clear";

  useEffect(() => {
    try {
      if (sessionStorage.getItem("araf-companion-hidden") === "1") setHidden(true);
    } catch {
      /* storage unavailable: the companion simply stays visible */
    }
  }, []);
  const hideForNow = () => {
    setOpen(false);
    setHidden(true);
    try {
      sessionStorage.setItem("araf-companion-hidden", "1");
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (props.showWelcome && welcome.current && !welcome.current.open) welcome.current.showModal();
    else if (props.showBriefing) {
      setOpen(true);
      setMin(false);
      void companionEventAction("BRIEFED");
    }
  }, [props.showWelcome, props.showBriefing]);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const h = (e: Event) => {
      const running = (e as CustomEvent<boolean>).detail;
      setGuiding((was) => {
        if (was && !running) {
          setCheer(true);
          t = setTimeout(() => setCheer(false), 4000);
        }
        return running;
      });
      if (running) setOpen(false);
    };
    window.addEventListener(TOUR_STATE_EVENT, h);
    return () => {
      window.removeEventListener(TOUR_STATE_EVENT, h);
      if (t) clearTimeout(t);
    };
  }, []);

  const closeWelcome = (tour: boolean) => {
    welcome.current?.close();
    void companionEventAction("WELCOMED");
    if (props.role && props.newToAraf) void onboardingEventAction(props.role, tour ? "SEEN" : "SKIP");
    if (tour && props.role) startTour(props.role);
  };
  const chooseMode = (m: Mode) => {
    setMode(m);
    void companionEventAction("MODE", m);
  };
  const toggleMin = (v: boolean) => {
    setMin(v);
    if (v) setOpen(false);
    void companionEventAction("MINIMISE", v);
  };

  const list = (grid: boolean) =>
    items.length ? (
      <ul className={`${s.items} ${grid ? s.itemsGrid : ""}`}>
        {items.map((i) => (
          <li key={i.key}>
            <Link href={i.href} className={`${s.item} ${i.tone === "action" ? s.itemAction : ""}`} onClick={() => setOpen(false)}>
              <b>{i.count}</b>
              <span>
                {i.label}
                {ITEM_HINT[i.key] && <em>{ITEM_HINT[i.key]}</em>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    ) : null;

  return (
    <>
      {props.showWelcome && (
        <dialog ref={welcome} className={s.welcome} aria-labelledby="araf-welcome-title" aria-describedby="araf-welcome-say" onCancel={() => closeWelcome(false)}>
          <div className={s.wBg} aria-hidden />
          <img className={s.wPortrait} src={c.portrait} alt="" />
          <button type="button" className={s.skip} onClick={() => closeWelcome(false)}>
            Skip
          </button>
          <div className={s.wCopy}>
            <ul className={s.team} aria-label="The ARAF Team">
              {props.team.map((m) => (
                <li key={m.code} className={m.code === c.code ? s.teamMe : undefined} aria-current={m.code === c.code ? "true" : undefined}>
                  <img src={m.avatar} alt="" />
                  <b>{firstOf(m.name)}</b>
                  <span>{m.designation}</span>
                </li>
              ))}
            </ul>
            <span className={s.tag}>The ARAF Team</span>
            <h2 id="araf-welcome-title" className={s.wTitle}>
              {props.greeting.headline}
            </h2>
            <div className={s.who}>
              <img src={c.avatar} alt="" />
              <div>
                <b>{c.name}</b>
                <span>
                  {c.designation} · your ARAF companion{props.roleLabel ? ` · You're working as ${props.roleLabel}` : ""}
                </span>
              </div>
            </div>
            <p id="araf-welcome-say" className={s.say}>
              <span className={s.voice}>
                {first} · {VOICE_LABEL[c.voice]}
              </span>
              {props.greeting.text}
              {props.greeting.followUp && <span className={s.follow}>{props.greeting.followUp}</span>}
            </p>
            {list(true)}
            <div className={s.ctas}>
              <button type="button" className={s.primary} onClick={() => closeWelcome(true)}>
                Let&apos;s get started
              </button>
              <button type="button" className={s.secondary} onClick={() => closeWelcome(false)}>
                Take me to my workspace
              </button>
            </div>
          </div>
          <div className={s.plate} aria-hidden>
            <b>{c.name}</b>
            <span>{c.designation}</span>
          </div>
        </dialog>
      )}

      <div className={`${s.dock} ${min ? s.dockMin : ""}`} hidden={hidden}>
        {open && (
          <section className={s.panel} role="dialog" aria-label={`${c.name}, your ARAF companion`}>
            <header className={s.pHead}>
              <img src={c.avatar} alt="" />
              <div>
                <b>{c.name}</b>
                <span>{c.designation}</span>
              </div>
              <button type="button" className={s.x} aria-label="Close" onClick={() => setOpen(false)}>
                ×
              </button>
            </header>
            <p className={s.pSay}>
              <span className={s.voice}>{props.greeting.headline}</span>
              {props.greeting.text}
              {props.greeting.followUp && <span className={s.follow}>{props.greeting.followUp}</span>}
            </p>
            {list(false)}
            <div className={s.modes} role="radiogroup" aria-label="How would you like help?">
              {MODES.map((m) => (
                <button key={m.mode} type="button" role="radio" aria-checked={mode === m.mode} className={`${s.mode} ${mode === m.mode ? s.modeOn : ""}`} onClick={() => chooseMode(m.mode)}>
                  {m.label}
                </button>
              ))}
            </div>
            <p className={s.hint}>{MODE_HINT[mode]}</p>
            <div className={s.pActions}>
              {props.role && (
                <button type="button" className={s.primary} onClick={() => props.role && startTour(props.role)}>
                  Show me around this workspace
                </button>
              )}
              <Link href="/help" className={s.link} onClick={() => setOpen(false)}>
                Help &amp; Guides
              </Link>
              <button type="button" className={s.link} onClick={() => toggleMin(true)}>
                Keep {first} small
              </button>
              <button type="button" className={s.link} onClick={hideForNow}>
                Hide until I next sign in
              </button>
            </div>
          </section>
        )}
        <button
          type="button"
          className={`${s.bubble} ${s[mood]}`}
          aria-expanded={open}
          aria-label={`${c.name}, your ARAF companion: ${MOOD_LABEL[mood]}${actionCount ? `, ${actionCount} waiting` : ""}`}
          onClick={() => {
            if (min) toggleMin(false);
            setOpen((o) => !o);
          }}
        >
          <img src={c.avatar} alt="" />
          {!min && <span className={s.mood}>{MOOD_LABEL[mood]}</span>}
          {actionCount > 0 && <span className={s.count}>{actionCount > 99 ? "99+" : actionCount}</span>}
        </button>
      </div>
    </>
  );
}
