import { ShieldAlert } from "lucide-react";
import { db } from "@/server/db";
import { insuranceSettings } from "@/server/domain/insurance";

/** Told at the start of every request: insurance is paid only on ARAF's instruction after final approval. */
export async function InsuranceNotice() {
  const s = await insuranceSettings(db);
  if (!s?.enabled) return null;
  return (
    <div className="alert alert-warn" role="note" style={{ marginBottom: "var(--space-4)" }}>
      <ShieldAlert className="icon" aria-hidden="true" />
      <span>
        <strong>Insurance: wait for ARAF&apos;s payment instruction.</strong> Do not collect or arrange any insurance payment now. After final approval, ARAF will give you the Takaful insurance instruction ({s.total_bp / 100}% of the approved amount, debited from the customer&apos;s AltBank account) and ask for evidence of payment. Any other insurance payment will be automatically rejected.
      </span>
    </div>
  );
}
