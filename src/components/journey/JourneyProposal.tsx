"use client";
/**
 * The credit proposal, as agreed (j12): one question at a time. The sections ARAF drafted from what the RM entered
 * come last and are marked for checking; a drafted text is saved only once the RM has opened it, so nothing goes in
 * the RM's name unseen. Every save sends all ten sections (the save stores exactly what it is given).
 */
import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight } from "lucide-react";
import shell from "./journey.module.css";
import s from "./screens.module.css";

export interface ProposalQuestion {
  key: string;
  label: string;
  hint: string;
  required: boolean;
  saved: string;
  draft: string | null;
}
type State = { ok?: boolean; error?: string | null; message?: string | null };

export function JourneyProposal({ applicationId, questions, canEdit, backHref, doneHref, action, startKey }: { applicationId: string; questions: ProposalQuestion[]; canEdit: boolean; backHref: string | null; doneHref: string; action: (p: State, fd: FormData) => Promise<State>; startKey?: string | null }) {
  const router = useRouter();
  // Yours first, then ARAF's drafts to check. Fixed when the screen opens, so saving does not reorder it.
  const [keys] = useState(() => [...questions.filter((q) => !q.draft || q.saved.trim()), ...questions.filter((q) => q.draft && !q.saved.trim())].map((q) => q.key));
  const [drafted] = useState(() => questions.filter((q) => q.draft && !q.saved.trim()).map((q) => q.key));
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const order = keys.map((k) => byKey.get(k)!).filter(Boolean);
  const yours = order.filter((q) => !drafted.includes(q.key));
  const firstOpen = order.findIndex((q) => q.required && !q.saved.trim());
  const [i, setI] = useState(() => {
    const k = startKey ? order.findIndex((q) => q.key === startKey) : -1;
    return k >= 0 ? k : Math.max(0, firstOpen);
  });
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(questions.map((q) => [q.key, q.saved])));
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  const [state, save, pending] = useActionState(action, {});
  const nextHref = useRef<string | number | null>(null);
  const q = order[i];
  const isDraft = drafted.includes(q.key);

  // Opening a drafted section shows ARAF's text for the RM to check; it is theirs once saved.
  useEffect(() => {
    if (isDraft && !seen.has(q.key)) {
      setSeen((x) => new Set(x).add(q.key));
      setText((t) => (t[q.key]?.trim() ? t : { ...t, [q.key]: q.draft ?? "" }));
    }
  }, [q.key, isDraft, seen, q.draft]);

  useEffect(() => {
    if (!state.ok || nextHref.current === null) return;
    const n = nextHref.current;
    nextHref.current = null;
    if (typeof n === "number") setI(n);
    else router.push(n);
    router.refresh();
  }, [state, router]);

  const go = (to: number | string) => {
    if (!canEdit) return typeof to === "number" ? setI(to) : router.push(to);
    nextHref.current = to;
    const fd = new FormData();
    fd.set("applicationId", applicationId);
    for (const x of questions) fd.set(`p_${x.key}`, text[x.key] ?? "");
    save(fd);
  };

  const ownNo = yours.findIndex((x) => x.key === q.key) + 1;
  const last = i === order.length - 1;
  const mark = (x: ProposalQuestion) => {
    const filled = (text[x.key] ?? "").trim().length > 0;
    if (x.key === q.key) return [s.bDark, "●"];
    if (filled) return [s.bMint, "✓"];
    return [drafted.includes(x.key) ? s.bSky : s.bAmber, "○"];
  };
  return (
    <>
      <div className={shell.pbody}>
        <div className={s.head}>
          <div>
            <div className={s.eye}>{isDraft ? "Drafted by ARAF · check it" : `Question ${ownNo} of ${yours.length} in your words`}</div>
            <h1 className={s.q}>{q.label}</h1>
            <p className={s.qs}>{q.hint}</p>
          </div>
          {drafted.length > 0 && <span className={`${s.badge} ${s.bSky}`}>{drafted.length} drafted for you · check</span>}
        </div>
        <div className={`${s.fx} ${s.fx1}`}>
          <div className={s.fl}>
            <label htmlFor={`p-${q.key}`}>
              {isDraft ? "ARAF's draft, from what you entered. Change anything that isn't right." : "Your answer"}
              {!q.required && <em> · optional</em>}
            </label>
            <textarea id={`p-${q.key}`} rows={8} style={{ minHeight: 190 }} value={text[q.key] ?? ""} onChange={(e) => setText({ ...text, [q.key]: e.target.value })} readOnly={!canEdit} />
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 14 }} aria-label="Sections">
          {order.map((x, n) => {
            const [cls, sym] = mark(x);
            return (
              <button key={x.key} type="button" className={`${s.badge} ${cls}`} style={{ border: 0, cursor: "pointer" }} onClick={() => go(n)} aria-current={x.key === q.key ? "step" : undefined}>
                {sym} {x.label}
              </button>
            );
          })}
        </div>
        {state.error && (
          <p className={s.blockers} role="alert">
            {state.error}
          </p>
        )}
      </div>
      <div className={shell.foot}>
        <div className={shell.footLeft}>
          <button type="button" className={shell.ghost} disabled={pending} onClick={() => (i > 0 ? go(i - 1) : backHref && go(backHref))}>
            <ArrowLeft className="icon" aria-hidden="true" /> Back
          </button>
          <span className={shell.note}>{pending ? "Saving…" : "Saved each time you move."}</span>
        </div>
        <button type="button" className={shell.gold} disabled={pending} onClick={() => go(last ? doneHref : i + 1)}>
          {pending ? "Saving…" : last ? "Continue" : "Next question"} <ArrowRight className="icon" aria-hidden="true" />
        </button>
      </div>
    </>
  );
}
