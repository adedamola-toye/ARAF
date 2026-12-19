/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { Check } from "lucide-react";
import { SaveAndClose } from "./JourneyFooter";
import s from "./journey.module.css";

export interface ShellStep {
  id: string;
  label: string;
  href: string;
  state: "done" | "current" | "todo" | "attention";
}
export interface ShellCompanion {
  name: string;
  designation: string;
  portrait: string;
  avatar: string;
}

/**
 * The agreed journey frame, full screen: logo, step bar, Save and close; the story card with the person's
 * companion and one line for this step (or the chapter title when the companion is off); the panel with one
 * question. The panel's own content and footer are passed in.
 */
export function JourneyShell(props: {
  chapter: string;
  title?: string;
  steps: ShellStep[];
  closeHref: string;
  companion: ShellCompanion | null;
  line: string;
  chips: string[];
  children: React.ReactNode;
}) {
  const cur = Math.max(0, props.steps.findIndex((x) => x.state === "current"));
  const lo = Math.max(0, cur - 2);
  const hi = Math.min(props.steps.length, cur + 3);
  const c = props.companion;
  return (
    <div className={s.root}>
      <header className={s.top}>
        <img className={s.logo} src="/email/alternative-bank-logo.png" alt="The Alternative Bank" />
        {props.steps.length > 0 && (
          <ol className={s.steps} aria-label="Steps">
            {lo > 0 && (
              <li className={s.done}>
                <span className={s.flat}>
                  <i>
                    <Check aria-hidden="true" />
                  </i>
                  {lo} done
                </span>
              </li>
            )}
            {props.steps.slice(lo, hi).map((x, i) => (
              <li key={x.id} className={x.state === "current" ? s.on : x.state === "done" ? s.done : x.state === "attention" ? s.warn : undefined}>
                {x.href ? (
                  <Link href={x.href} aria-current={x.state === "current" ? "step" : undefined}>
                    <i>{x.state === "done" ? <Check aria-hidden="true" /> : lo + i + 1}</i>
                    {x.label}
                  </Link>
                ) : (
                  <span className={s.flat}>
                    <i>{x.state === "done" ? <Check aria-hidden="true" /> : lo + i + 1}</i>
                    {x.label}
                  </span>
                )}
              </li>
            ))}
            {hi < props.steps.length && <li className={s.more}>+{props.steps.length - hi} more</li>}
          </ol>
        )}
        <SaveAndClose href={props.closeHref} />
      </header>
      <div className={s.stage}>
        <aside className={s.story} aria-label={c ? `${c.name}, your ARAF companion` : "About this step"}>
          <div className={s.dots} />
          <span className={s.ch}>{props.chapter}</span>
          {c ? (
            <div className={s.port}>
              <img src={c.portrait} alt="" />
              <div className={s.plate}>
                <b>{c.name}</b>
                <span>{c.designation}</span>
              </div>
            </div>
          ) : (
            <>
              {props.title && <h2 className={s.plainTitle}>{props.title}</h2>}
              <div className={s.port} />
            </>
          )}
          <div className={s.say} role="status">
            {c && <div className={s.v}>{c.name.split(/\s+/)[0]}</div>}
            {c && props.title && <h2 className={s.sayTitle}>{props.title}</h2>}
            <p>{props.line}</p>
          </div>
          <ul className={s.trail} aria-label="So far">
            {props.chips.length > 3 && <li>+{props.chips.length - 3} earlier</li>}
            {props.chips.slice(-3).map((t) => (
              <li key={t}>
                <Check aria-hidden="true" /> {t}
              </li>
            ))}
          </ul>
        </aside>
        <section className={s.panel}>{props.children}</section>
      </div>
    </div>
  );
}

export const shellStyles = s;
