import Link from "next/link";
import type { ReactNode } from "react";

export type Tone = "yellow" | "blue" | "green" | "red" | "violet" | "neutral";

/**
 * Soft-coloured stat card: an icon in a tinted circle, a short label, a bold value and an optional hint.
 * With `href` the whole card is a link. Colour is never the only signal: the label always says what it is.
 */
export function StatTile({ tone = "neutral", icon, label, value, hint, href, privateValue }: { tone?: Tone; icon: ReactNode; label: string; value: ReactNode; hint?: ReactNode; href?: string; privateValue?: boolean }) {
  const body = (
    <>
      <span className="tile-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="tile-label">{label}</span>
      <span className="tile-value tnum" data-private={privateValue ? "" : undefined}>
        {value}
      </span>
      {hint !== undefined && <span className="tile-hint">{hint}</span>}
    </>
  );
  return href ? (
    <Link href={href} className={`tile tile-${tone} tile-link`}>
      {body}
    </Link>
  ) : (
    <div className={`tile tile-${tone}`}>{body}</div>
  );
}

export function TileRow({ children, label }: { children: ReactNode; label: string }) {
  return (
    <section className="tile-row" aria-label={label}>
      {children}
    </section>
  );
}

/** Initials in a soft circle; the tint is chosen from the name so the same customer keeps the same colour. */
export function Avatar({ name, size = 40 }: { name: string | null | undefined; size?: number }) {
  const n = (name ?? "").replace(/trading as.*/i, "").trim();
  const parts = n.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  const initials = ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase() || "•";
  let h = 0;
  for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const tones: Tone[] = ["yellow", "blue", "green", "violet", "red"];
  return (
    <span className={`avatar avatar-${tones[h % tones.length]}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }} aria-hidden="true">
      {initials}
    </span>
  );
}

/** The large balance card (a savings-style card): label, a big amount, a line of context and actions. */
export function HeroBalance({ icon, label, amount, meta, actions, labelId }: { icon: ReactNode; label: string; amount: ReactNode; meta?: ReactNode; actions?: ReactNode; labelId?: string }) {
  return (
    <section className="hero-balance" aria-labelledby={labelId}>
      <span className="hero-orb hero-orb-a" aria-hidden="true" />
      <span className="hero-orb hero-orb-b" aria-hidden="true" />
      <span className="hero-label" id={labelId}>
        <span className="hero-icon" aria-hidden="true">
          {icon}
        </span>
        {label}
      </span>
      <strong className="hero-amount tnum" data-private="">
        {amount}
      </strong>
      {meta && <span className="hero-meta">{meta}</span>}
      {actions && <div className="hero-actions">{actions}</div>}
    </section>
  );
}

/** Three-step progress for a request (e.g. Approved → Offer generated → Signed): done, current and to come. */
export function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="steps" aria-label={`Step ${Math.min(current + 1, steps.length)} of ${steps.length}`}>
      {steps.map((s, i) => (
        <li key={s} data-state={i < current ? "done" : i === current ? "now" : "todo"}>
          <span className="dot" aria-hidden="true" />
          <span className="lbl">{s}</span>
        </li>
      ))}
    </ol>
  );
}
