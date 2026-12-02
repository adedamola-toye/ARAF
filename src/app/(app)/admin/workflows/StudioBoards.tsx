"use client";
/**
 * Workflow Studio boards: the approval route as connected stage cards and the credit routes as cards with approver
 * slots. Cards are moved by dragging (mouse) or with the buttons and pickers on each card (keyboard and touch), so
 * nothing depends on drag-and-drop alone. The boards only edit the draft definition; every rule is still checked by
 * validateDefinition in the browser and again on the server before publication.
 */
import { useState, type DragEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, GripVertical, Lock, Plus, X } from "lucide-react";
import { BUSINESS_STAGE_ROLE, BUSINESS_STAGE_TYPES, CREDIT_AUTHORITY, MAX_KOBO, MIN_KOBO, ROLE_NAMES, STAGE_NAMES, conditionLabel, naira, type BusinessStage, type BusinessStageType, type CreditBand } from "@/lib/approval-workflow";

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** A locked card for a mandatory stage. */
export function FixedCard({ name, roles, note }: { name: string; roles: string; note?: string }) {
  return (
    <li className="wfs-card is-fixed">
      <div className="wfs-card-top">
        <Lock className="icon" aria-hidden="true" />
        <span className="wfs-tag">Mandatory</span>
      </div>
      <strong className="wfs-name">{name}</strong>
      <span className="wfs-role">{roles}</span>
      {note && <span className="wfs-note">{note}</span>}
    </li>
  );
}

type Drag = { kind: "route"; index: number } | { kind: "tray"; stage: BusinessStageType } | null;

/**
 * One approval route as a row of connected cards. Business-review cards (between `before` and `after`, which are
 * fixed) can be dragged to reorder, dragged back to the tray to remove, or dragged in from the tray to add. Clicking
 * a card opens its settings (amount conditions).
 */
export function RouteBoard({
  stages,
  onChange,
  before,
  after,
  renderSettings,
  label,
}: {
  stages: BusinessStage[];
  onChange: (s: BusinessStage[]) => void;
  before: ReactNode;
  after: ReactNode;
  renderSettings: (s: BusinessStage, i: number, set: (patch: Partial<BusinessStage>) => void) => ReactNode;
  label: string;
}) {
  const [drag, setDrag] = useState<Drag>(null);
  const [over, setOver] = useState<{ at: number; side: "before" | "after" } | "tray" | null>(null);
  const [open, setOpen] = useState<BusinessStageType | null>(null);
  const tray = BUSINESS_STAGE_TYPES.filter((t) => !stages.some((s) => s.stage === t));

  const insertAt = (target: number) => {
    if (!drag) return;
    if (drag.kind === "tray") {
      const n = [...stages];
      n.splice(target, 0, { stage: drag.stage, minKobo: null, maxKobo: null });
      onChange(n);
      setOpen(drag.stage);
    } else {
      const n = [...stages];
      const [m] = n.splice(drag.index, 1);
      n.splice(target > drag.index ? target - 1 : target, 0, m);
      onChange(n);
    }
  };
  const remove = (i: number) => {
    if (open === stages[i].stage) setOpen(null);
    onChange(stages.filter((_, j) => j !== i));
  };
  const move = (i: number, d: -1 | 1) => {
    const n = [...stages];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    onChange(n);
  };
  // Where a drop on card `i` lands: before it on its left half, after it on its right half. Nothing changes size
  // while dragging, so the cards never move under the pointer.
  const sideOf = (e: DragEvent): "before" | "after" => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return e.clientX > r.left + r.width / 2 ? "after" : "before";
  };
  const cardDrop = (i: number) => ({
    onDragOver: (e: DragEvent) => {
      if (!drag) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const side = sideOf(e);
      if (!over || over === "tray" || over.at !== i || over.side !== side) setOver({ at: i, side });
    },
    onDragLeave: () => setOver((o) => (o && o !== "tray" && o.at === i ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      insertAt(sideOf(e) === "after" ? i + 1 : i);
      setDrag(null);
      setOver(null);
    },
  });
  const trayDrop = {
    onDragOver: (e: DragEvent) => {
      if (drag?.kind !== "route") return;
      e.preventDefault();
      if (over !== "tray") setOver("tray");
    },
    onDragLeave: () => setOver((o) => (o === "tray" ? null : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      if (drag?.kind === "route") remove(drag.index);
      setDrag(null);
      setOver(null);
    },
  };
  const start = (d: Drag) => (e: DragEvent) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", d?.kind === "tray" ? d.stage : String(d?.index));
    setDrag(d);
  };
  const end = () => {
    setDrag(null);
    setOver(null);
  };
  const openStage = stages.findIndex((s) => s.stage === open);

  return (
    <div className="wfs">
      <ol className="wfs-flow" aria-label={`${label}: stages in order`}>
        {before}
        {stages.map((s, i) => (
          <li
              key={s.stage}
              className={`wfs-card is-movable${open === s.stage ? " is-open" : ""}${drag?.kind === "route" && drag.index === i ? " is-dragging" : ""}${over && over !== "tray" && over.at === i ? ` is-over-${over.side}` : ""}`}
              draggable
              onDragStart={start({ kind: "route", index: i })}
              onDragEnd={end}
              {...cardDrop(i)}
            >
              <div className="wfs-card-top">
                <GripVertical className="icon wfs-grip" aria-hidden="true" />
                <span className="wfs-tag is-step">Step {i + 1}</span>
                <button type="button" className="wfs-x" aria-label={`Remove ${STAGE_NAMES[s.stage]}`} onClick={() => remove(i)}>
                  <X className="icon" aria-hidden="true" />
                </button>
              </div>
              <button type="button" className="wfs-open" aria-expanded={open === s.stage} onClick={() => setOpen(open === s.stage ? null : s.stage)}>
                <strong className="wfs-name">{STAGE_NAMES[s.stage]}</strong>
                <span className="wfs-role">{ROLE_NAMES[BUSINESS_STAGE_ROLE[s.stage]]}</span>
                <span className="wfs-note">
                  {conditionLabel(s) ? `Applies ${conditionLabel(s)}` : "All amounts"}
                  {s.followProductConfig ? " · when the product requires it" : ""}
                </span>
              </button>
              <div className="wfs-move">
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`Move ${STAGE_NAMES[s.stage]} earlier`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowLeft className="icon" aria-hidden="true" />
                </button>
                <button type="button" className="btn btn-ghost btn-sm" aria-label={`Move ${STAGE_NAMES[s.stage]} later`} disabled={i === stages.length - 1} onClick={() => move(i, 1)}>
                  <ArrowRight className="icon" aria-hidden="true" />
                </button>
              </div>
            </li>
        ))}
        {after}
      </ol>

      {openStage >= 0 && (
        <div className="wfs-settings" role="region" aria-label={`${STAGE_NAMES[stages[openStage].stage]} settings`}>
          <div className="wfs-settings-head">
            <strong>{STAGE_NAMES[stages[openStage].stage]}</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(null)}>
              Done
            </button>
          </div>
          {renderSettings(stages[openStage], openStage, (patch) => onChange(stages.map((x, j) => (j === openStage ? { ...x, ...patch } : x))))}
        </div>
      )}

      <div className={`wfs-tray${drag?.kind === "route" ? " is-live" : ""}${over === "tray" ? " is-over" : ""}`} {...trayDrop}>
        <span className="small muted">{tray.length ? "Available stages: drag one into the route, or tap Add." : "Every optional stage is on the route. Drag a card here to remove it."}</span>
        {tray.map((t) => (
          <div key={t} className="wfs-chip-card" draggable onDragStart={start({ kind: "tray", stage: t })} onDragEnd={end}>
            <GripVertical className="icon wfs-grip" aria-hidden="true" />
            <span>
              <strong>{STAGE_NAMES[t]}</strong>
              <span className="small muted"> · {ROLE_NAMES[BUSINESS_STAGE_ROLE[t]]}</span>
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                onChange([...stages, { stage: t, minKobo: null, maxKobo: null }]);
                setOpen(t);
              }}
            >
              <Plus className="icon" aria-hidden="true" /> Add
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

type Level = "first" | "second";
const LEVEL_LABEL: Record<Level, string> = { first: "First credit review", second: "Concurrence (second review)" };
type RoleDrag = { role: string; level: Level; from?: number } | null;

/**
 * Credit routes as cards. Each card is an amount band with two approver slots; roles are chips dragged from the
 * palette (or from another card) onto a slot, or assigned with the picker. A chip whose authority is below the
 * band's upper limit is flagged; publication refuses it.
 */
export function CreditBoard({ bands, onChange, amountField }: { bands: CreditBand[]; onChange: (b: CreditBand[]) => void; amountField: (b: CreditBand, i: number, which: "min" | "max") => ReactNode }) {
  const [drag, setDrag] = useState<RoleDrag>(null);
  const [over, setOver] = useState<string | null>(null);
  const key = (l: Level): "firstReviewRoles" | "secondReviewRoles" => (l === "first" ? "firstReviewRoles" : "secondReviewRoles");
  const set = (i: number, patch: Partial<CreditBand>) => onChange(bands.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const assign = (i: number, level: Level, role: string) => {
    const list = bands[i][key(level)];
    if (!list.includes(role)) set(i, { [key(level)]: [...list, role] });
  };
  const unassign = (i: number, level: Level, role: string) => set(i, { [key(level)]: bands[i][key(level)].filter((r) => r !== role) });
  const add = () => {
    const last = bands[bands.length - 1];
    if (!last) return onChange([{ minKobo: MIN_KOBO, maxKobo: MAX_KOBO, firstReviewRoles: ["CREDIT_OFFICER_3"], secondReviewRoles: ["CREDIT_LEAD_1", "CREDIT_LEAD_2"] }]);
    const mid = Math.floor((last.minKobo + last.maxKobo) / 2 / 100) * 100;
    onChange([...bands.slice(0, -1), { ...last, maxKobo: mid }, { ...clone(last), minKobo: mid + 1 }]);
  };

  const slot = (i: number, level: Level) => {
    const b = bands[i];
    const id = `${i}-${level}`;
    const roles = b[key(level)];
    const choices = Object.keys(CREDIT_AUTHORITY[level]).filter((r) => !roles.includes(r));
    const accepts = drag?.level === level;
    return (
      <div
        key={level}
        className={`wfs-slot${accepts ? " is-live" : ""}${over === id ? " is-over" : ""}`}
        onDragOver={(e) => {
          if (!accepts) return;
          e.preventDefault();
          if (over !== id) setOver(id);
        }}
        onDragLeave={() => setOver((o) => (o === id ? null : o))}
        onDrop={(e) => {
          e.preventDefault();
          if (drag && accepts) {
            if (drag.from !== undefined && drag.from !== i) {
              // Moving a chip from another route: take it off that route and put it on this one.
              const n = bands.map((x, j) => (j === drag.from ? { ...x, [key(level)]: x[key(level)].filter((r) => r !== drag.role) } : x));
              if (!n[i][key(level)].includes(drag.role)) n[i] = { ...n[i], [key(level)]: [...n[i][key(level)], drag.role] };
              onChange(n);
            } else assign(i, level, drag.role);
          }
          setDrag(null);
          setOver(null);
        }}
      >
        <span className="wfs-slot-label">{LEVEL_LABEL[level]}</span>
        <div className="wfs-chips">
          {roles.length === 0 && <span className="small muted">Drop a role here</span>}
          {roles.map((r) => {
            const auth = CREDIT_AUTHORITY[level][r];
            const short = auth !== undefined && auth < b.maxKobo;
            return (
              <span key={r} className={`wfs-role-chip${short ? " is-short" : ""}`} draggable onDragStart={(e) => (e.dataTransfer.setData("text/plain", r), setDrag({ role: r, level, from: i }))} onDragEnd={() => (setDrag(null), setOver(null))} title={short ? `Authority only up to ${naira(auth)}` : undefined}>
                {ROLE_NAMES[r] ?? r}
                {short && <span className="sr-only"> (above this role&apos;s authority)</span>}
                <button type="button" aria-label={`Remove ${ROLE_NAMES[r] ?? r} from ${LEVEL_LABEL[level]}, route ${i + 1}`} onClick={() => unassign(i, level, r)}>
                  <X className="icon" aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
        {choices.length > 0 && (
          <select
            className="wfs-assign"
            aria-label={`Assign a role to ${LEVEL_LABEL[level]}, route ${i + 1}`}
            value=""
            onChange={(e) => {
              if (e.target.value) assign(i, level, e.target.value);
            }}
          >
            <option value="">+ Assign…</option>
            {choices.map((r) => (
              <option key={r} value={r}>
                {ROLE_NAMES[r]} (up to {naira(CREDIT_AUTHORITY[level][r])})
              </option>
            ))}
          </select>
        )}
      </div>
    );
  };

  return (
    <div className="wfs">
      <div className="wfs-palette" aria-label="Credit approver roles">
        {(["first", "second"] as const).map((level) => (
          <div key={level} className="wfs-palette-row">
            <span className="wfs-slot-label">{LEVEL_LABEL[level]}</span>
            {Object.entries(CREDIT_AUTHORITY[level]).map(([r, auth]) => (
              <span key={r} className="wfs-role-chip is-source" draggable onDragStart={(e) => (e.dataTransfer.setData("text/plain", r), setDrag({ role: r, level }))} onDragEnd={() => (setDrag(null), setOver(null))}>
                <GripVertical className="icon wfs-grip" aria-hidden="true" />
                {ROLE_NAMES[r]} <span className="muted">≤ {naira(auth)}</span>
              </span>
            ))}
          </div>
        ))}
        <span className="small muted">Drag a role onto a route&apos;s slot, or use + Assign on the card.</span>
      </div>
      <ol className="wfs-bands">
        {bands.map((b, i) => (
          <li key={i} className="wfs-band">
            <div className="wfs-card-top">
              <span className="wfs-tag is-step">Route {i + 1}</span>
              {bands.length > 1 && (
                <button type="button" className="wfs-x" aria-label={`Remove route ${i + 1}`} onClick={() => onChange(bands.filter((_, j) => j !== i))}>
                  <X className="icon" aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="wfs-range">
              {amountField(b, i, "min")}
              {amountField(b, i, "max")}
            </div>
            {slot(i, "first")}
            {slot(i, "second")}
          </li>
        ))}
        <li className="wfs-band is-add">
          <button type="button" className="btn btn-sm" onClick={add}>
            <Plus className="icon" aria-hidden="true" /> Split the highest route
          </button>
        </li>
      </ol>
    </div>
  );
}
