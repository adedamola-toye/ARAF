"use client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/forms";
import { addPdoRuleAction, endPdoRuleAction, setCentralAction, setTwoLevelAction } from "./actions";

/** A one-line change with a mandatory reason (every routing change is audited). */
export function ReasonButton({ kind, id, on, label }: { kind: "central" | "endRule" | "twoLevel"; id?: string; on?: boolean; label: string }) {
  const [open, setOpen] = useState(false);
  const action = kind === "central" ? setCentralAction : kind === "endRule" ? endPdoRuleAction : setTwoLevelAction;
  if (!open)
    return (
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  return (
    <ActionForm action={action} className="row dr-reason">
      {(st) => (
        <>
          {kind === "central" && <input type="hidden" name="staffId" value={id} />}
          {kind === "central" && <input type="hidden" name="central" value={on ? "1" : "0"} />}
          {kind === "endRule" && <input type="hidden" name="id" value={id} />}
          {kind === "twoLevel" && <input type="hidden" name="enabled" value={on ? "1" : "0"} />}
          <div className="field" style={{ margin: 0, minWidth: 220, flex: 1 }}>
            <input name="reason" required minLength={5} placeholder="Reason (audited)" aria-label="Reason" autoFocus />
            {st.fields?.reason && <span className="err">{st.fields.reason}</span>}
          </div>
          <SubmitButton className="btn btn-dark btn-sm">{label}</SubmitButton>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </>
      )}
    </ActionForm>
  );
}

const KIND_HINT: Record<string, string> = {
  ORIGINATOR: "Email of the RM or officer who starts the request",
  TEAM: "Team name, as on the request",
  BUSINESS_UNIT: "Business unit, as on the request or the initiator's profile",
  PRODUCT: "Product code",
};

export function AddRuleForm({ pdos, kinds, products }: { pdos: { id: string; name: string }[]; kinds: [string, string][]; products: { code: string; name: string }[] }) {
  const [kind, setKind] = useState("CENTRAL");
  return (
    <ActionForm action={addPdoRuleAction} className="stack">
      {(st) => (
        <>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="r-kind">Requests that match</label>
              <select id="r-kind" name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                {kinds.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            {kind !== "CENTRAL" && (
              <div className="field">
                <label htmlFor="r-value">Value</label>
                {kind === "PRODUCT" ? (
                  <select id="r-value" name="value" required>
                    {products.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input id="r-value" name="value" required />
                )}
                <span className="hint">{KIND_HINT[kind]}</span>
                {st.fields?.value && <span className="err">{st.fields.value}</span>}
              </div>
            )}
            <div className="field">
              <label htmlFor="r-staff">Goes to Pre-disbursement Officer</label>
              <select id="r-staff" name="staffId" required disabled={!pdos.length}>
                {pdos.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {!pdos.length && <span className="hint">No one holds the Pre-disbursement Officer role yet. Assign the role in Staff first.</span>}
              {st.fields?.staffId && <span className="err">{st.fields.staffId}</span>}
            </div>
            <div className="field">
              <label htmlFor="r-reason">Reason</label>
              <input id="r-reason" name="reason" required minLength={5} />
              {st.fields?.reason && <span className="err">{st.fields.reason}</span>}
            </div>
          </div>
          <div>
            <SubmitButton className="btn btn-dark">Add rule</SubmitButton>
          </div>
        </>
      )}
    </ActionForm>
  );
}
