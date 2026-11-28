import { DAO_CODE_HINT } from "@/lib/dao";
import { BRANCH_CODE_HINT } from "@/lib/branch";

export interface Attribution {
  lastDaoCode: string | null;
  lastBranchCode: string | null;
}

/**
 * Booking attribution at the start of a request: the originator enters the DAO Code and Branch Code, pre-filled
 * with the codes they used on their previous request. The server checks both again.
 */
export function AttributionFields({ a }: { a: Attribution }) {
  const remembered = !!(a.lastDaoCode || a.lastBranchCode);
  return (
    <div className="stack" style={{ maxWidth: 760, gap: 6 }}>
      <div className="grid-2" style={{ alignItems: "start" }}>
        <div className="field">
          <label htmlFor="daoCode">DAO code</label>
          <input id="daoCode" name="daoCode" required minLength={2} maxLength={30} autoComplete="off" placeholder="e.g. DAO-1001" defaultValue={a.lastDaoCode ?? ""} style={{ textTransform: "uppercase" }} aria-describedby="attr-hint" />
          <span className="hint">{DAO_CODE_HINT}</span>
        </div>
        <div className="field">
          <label htmlFor="branchCode">Branch code</label>
          <input id="branchCode" name="branchCode" required maxLength={12} autoComplete="off" placeholder="e.g. 0012" defaultValue={a.lastBranchCode ?? ""} style={{ textTransform: "uppercase" }} aria-describedby="attr-hint" />
          <span className="hint">{BRANCH_CODE_HINT}</span>
        </div>
      </div>
      <span className="hint" id="attr-hint">
        {remembered ? "Pre-filled with the codes you used last; change them if this request is booked differently." : "Required before anything else; they are used to book this facility. Leading zeros are kept."}
      </span>
    </div>
  );
}
