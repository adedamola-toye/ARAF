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
 * One step per screen. Left: the chapter and the person's ARAF Team companion with one line for this step
 * (or a plain chapter panel when the companion is switched off). Right: the step itself.
 */
export function JourneyShell(props: {
  eyebrow: string;
  chapter: string;
  steps: ShellStep[];
  closeHref: string;
  classicHref?: string | null;
  companion: ShellCompanion | null;
  line: string;
  chips: string[];
  banner?: React.ReactNode;
  children: React.ReactNode;
}) {
  const cur = Math.max(0, props.steps.findIndex((x) => x.state === "current"));
  const lo = Math.max(0, cur - 2);
  const hi = Math.min(props.steps.length, cur + 3);
  const c = props.companion;
  const first = c?.name.split(/\s+/)[0];
  return (
    <div className={s.journey}>
      <div className={s.top}>
        <ol className={s.steps} aria-label="Steps">
          {lo > 0 && (
            <li className={s.done}>
              <i>
                <Check aria-hidden="true" />
              </i>
              {lo} earlier
            </li>
          )}
          {props.steps.slice(lo, hi).map((x, i) => (
            <li key={x.id} className={x.state === "current" ? s.on : x.state === "done" ? s.done : x.state === "attention" ? s.warn : undefined} aria-current={x.state === "current" ? "step" : undefined}>
              <Link href={x.href}>
                <i>{x.state === "done" ? <Check aria-hidden="true" /> : lo + i + 1}</i>
                {x.label}
              </Link>
            </li>
          ))}
          {hi < props.steps.length && <li className={s.more}>+{props.steps.length - hi} more</li>}
        </ol>
        <div className={s.topRight}>
          {props.classicHref && (
            <Link href={props.classicHref} className={s.classic}>
              Full form
            </Link>
          )}
          <SaveAndClose href={props.closeHref} />
        </div>
      </div>
      <div className={s.stage}>
        <aside className={`${s.story} ${c ? "" : s.plain}`} aria-label={c ? `${c.name}, your ARAF companion` : "About this step"}>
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
            <div className={s.port} />
          )}
          <div className={s.say} role="status">
            {first && <span className={s.who}>{first}</span>}
            <img className={s.mini} src={c?.avatar ?? ""} alt="" hidden={!c} />
            <p>{props.line}</p>
          </div>
          {props.chips.length > 0 && (
            <ul className={s.chips} aria-label="So far">
              {props.chips.length > 3 && <li>+{props.chips.length - 3} earlier</li>}
              {props.chips.slice(-3).map((t) => (
                <li key={t}>
                  <Check aria-hidden="true" /> {t}
                </li>
              ))}
            </ul>
          )}
        </aside>
        <section className={s.panel}>
          <span className={s.eyebrow}>{props.eyebrow}</span>
          {props.banner}
          {props.children}
        </section>
      </div>
    </div>
  );
}
