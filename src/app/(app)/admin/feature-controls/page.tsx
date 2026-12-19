import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { NEEDS_BANK_APPROVAL, switchHistory, switchState, type SwitchKey } from "@/server/domain/switches";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { SwitchForm } from "./SwitchForm";
import { readerCredentialPresent } from "@/server/ai/document-reader-model";

export const metadata = { title: "Feature controls" };

const EXPLAIN: Record<SwitchKey, { on: string[]; off: string[] }> = {
  VF_TL_PHOTO_REVIEW: {
    on: [
      "At RM Team Lead review of Vendor Financing, the Business Photograph Verification section is shown.",
      "The Team Lead uploads an existing photograph from the gallery or files, or skips it with a mandatory reason.",
      "A skip notifies the Unit Head (notification centre, queue, request page and email). It is never an automatic rejection.",
    ],
    off: ["No extra photograph step and no skip reason. Existing KYC, BVN and SeedFi controls are unchanged.", "Photographs and skip reasons already recorded are kept."],
  },
  BOUQUET_APPROVALS: {
    on: [
      "Divisional Heads can concur with a bouquet of facilities that every preceding officer has approved, after sampling and inspecting, with exclusions and a mandatory acknowledgement.",
      "Only products named in Bouquet settings take part; facilities with material exceptions always stay for individual review.",
      "Turn on only after the bank's risk governance has approved bouquet concurrence.",
    ],
    off: ["Every facility needs its own Divisional Head decision (current behaviour).", "Bouquets and their audit history are kept; an open bouquet cannot be concurred while this is off."],
  },
  AI_DOCUMENT_READER: {
    on: [
      "ARAF reads every current, virus-checked document on open facilities one after the other (PDF and images), then checks the documents against each other and against the request.",
      "Each document is sent to the AI provider (Anthropic Claude) to be read. Turning this on records the Bank's approval (D-15): you confirm it and give the approval reference, and both are kept in the change history.",
      "Officers see what each document appears to be, its key details and anything to check. Readings are suggestions: nothing is verified, approved, rejected or blocked by them. Full BVNs and account numbers are never stored.",
    ],
    off: ["No document is sent to the AI provider (current behaviour).", "Readings already made are kept but hidden."],
  },
  ARAF_AUTO_REVIEW: {
    on: [
      "Each retail request is reviewed as soon as the RM submits it: SeedFi, affordability and product policy, duplicates, and Automatic Statement Analysis (Periculum), which ARAF starts itself.",
      "Go: the request carries on. Justify: the RM explains each flagged point before the reviewer can move it on. Fix: it is returned to the RM to correct, or the RM asks the Unit Head for an exception.",
      "The verdict appears within minutes; when Periculum finishes later, the review is updated.",
    ],
    off: ["No automatic review: requests go straight to their first reviewer (earlier behaviour).", "Reviews, answers and exceptions already recorded are kept."],
  },
  ARAF_TEAM: {
    on: [
      "Each person is given an ARAF Team companion the first time they sign in, spread evenly across the team. Nothing about the person is used to choose.",
      "The companion welcomes new staff, gives a short briefing to returning staff from what is actually in their queue, and stays in the corner of the screen.",
      "Companions guide only: they never approve, decline, submit or change a facility.",
    ],
    off: ["No companion, welcome or briefing (current behaviour).", "Assignments already made are kept."],
  },
  ARAF_SPOTLIGHT: {
    on: [
      "Step-by-step on-screen guidance: ARAF dims the page, highlights the next thing to use and moves on when the person does it.",
      "The person always does the final action themselves. Spotlight never clicks submit, approve or decline.",
    ],
    off: ["No on-screen guidance (current behaviour). The existing Help & Guides tours are unchanged."],
  },
  ARAF_JOURNEY: {
    on: [
      "Retail requests open one step per screen: customer, credit check, work, facility, vendor, repayment account, affordability, documents, proposal, origination, then submit.",
      "The fields, rules, checks and save path are exactly those of the full form. Moving between steps saves the draft.",
      "The person's ARAF Team companion appears beside each step when the ARAF Team is on. The full form stays one click away.",
    ],
    off: ["Retail requests open in the full form (current behaviour)."],
  },
  ARAF_STATEMENT_DSR: {
    on: [
      "ARAF works out affordability from the customer's bank statements: income for the product's DSR basis, facility repayments it finds, and the turnover for the principal cap. The RM no longer types these figures.",
      "The RM asks ARAF to read the statements while preparing the request. Submission waits until the DSR is ready.",
      "The RM can still declare other verified income (with evidence) and a security deposit. Existing facilities from the credit bureau are added when that feed is available.",
    ],
    off: ["The RM enters income, existing obligations and turnover, and the DSR uses those figures (current behaviour)."],
  },
  REPAYMENT_TRACKER: {
    on: ["Leadership, credit and collections see Repayment monitoring (manual entries only while core banking is not connected)."],
    off: ["Only Super Admins see Repayment monitoring."],
  },
};

export default async function FeatureControls() {
  await requireSuperAdmin();
  const keys: SwitchKey[] = ["ARAF_TEAM", "ARAF_JOURNEY", "ARAF_STATEMENT_DSR", "BOUQUET_APPROVALS", "VF_TL_PHOTO_REVIEW", "REPAYMENT_TRACKER", "AI_DOCUMENT_READER"];
  const rows = await Promise.all(keys.map(async (k) => ({ k, s: await switchState(db, k), h: await switchHistory(db, k) })));
  return (
    <>
      <PageHeader eyebrow="Administration" title="Feature controls" intro="Switch controlled features on or off. Each change needs a reason and is recorded (previous value, new value, who and when). The server enforces each setting; a review already in progress keeps the setting it started with." />
      <div className="stack">
        {rows.map(({ k, s, h }) =>
          s ? (
            <section key={k} className="card" aria-labelledby={`h-${k}`}>
              <div className="card-head">
                <h2 id={`h-${k}`}>{s.label}</h2>
                <span className={`badge ${s.enabled ? "badge-green" : ""}`}>{s.enabled ? "ON" : "OFF"}</span>
              </div>
              <div className="grid-2">
                <div>
                  <p className="eyebrow">When ON</p>
                  <ul className="small">{EXPLAIN[k].on.map((t) => <li key={t}>{t}</li>)}</ul>
                </div>
                <div>
                  <p className="eyebrow">When OFF</p>
                  <ul className="small">{EXPLAIN[k].off.map((t) => <li key={t}>{t}</li>)}</ul>
                </div>
              </div>
              {k === "AI_DOCUMENT_READER" && (
                <p className="small" role="status">AI provider key on the server: {readerCredentialPresent() ? "configured" : "not configured (set it in the server environment; it is never shown here). Documents are read only when this switch is ON and the key is configured"}.</p>
              )}
              <div className="subpanel">
                <h3>Change this setting</h3>
              <SwitchForm k={k} enabled={s.enabled} approval={NEEDS_BANK_APPROVAL[k]} />
              <details style={{ marginTop: "var(--space-3)" }}>
                <summary className="small">Change history ({h.length})</summary>
                {h.length ? (
                  <ul className="plain-list small">
                    {h.map((x, i) => (
                      <li key={i}>
                        {formatLagos(x.occurred_at)} · {x.actor ?? "system"} · {x.before ? "ON" : "OFF"} → {x.after ? "ON" : "OFF"}
                        {x.reason ? ` · ${x.reason}` : ""}
                        {x.approval_ref ? ` · Bank approval ${x.approval_ref}` : ""}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="small muted">Not changed since it was introduced.</p>
                )}
              </details>
              </div>
            </section>
          ) : null,
        )}
      </div>
    </>
  );
}
