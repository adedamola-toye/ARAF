import { DAO_CODE_HINT } from "@/lib/dao";

export interface Attribution {
  lastDaoCode: string | null;
  branches: { code: string; name: string; isDefault: boolean }[];
}

/**
 * Booking attribution at the start of a request. The originator types the DAO Code (pre-filled with the one they
 * used last). Branch: chosen automatically with one branch, picked from the originator's own branches with several.
 * The server checks both again.
 */
export function AttributionFields({ a }: { a: Attribution }) {
  const def = a.branches.find((b) => b.isDefault) ?? a.branches[0];
  return (
    <div className="grid-2" style={{ maxWidth: 760, alignItems: "start" }}>
      <div className="field">
        <label htmlFor="daoCode">DAO code</label>
        <input id="daoCode" name="daoCode" required minLength={2} maxLength={30} autoComplete="off" placeholder="e.g. DAO-1001" defaultValue={a.lastDaoCode ?? ""} style={{ textTransform: "uppercase" }} aria-describedby="daoCode-hint" />
        <span className="hint" id="daoCode-hint">
          {a.lastDaoCode ? "Pre-filled with the code you used last; change it if this request is booked under another code." : `${DAO_CODE_HINT}. Required before anything else; it identifies the account officer on this request.`}
        </span>
      </div>
      {a.branches.length > 1 ? (
        <div className="field">
          <label htmlFor="branchCode">Branch</label>
          <select id="branchCode" name="branchCode" defaultValue={def?.code}>
            {a.branches.map((b) => (
              <option key={b.code} value={b.code}>
                {b.name} ({b.code})
              </option>
            ))}
          </select>
          <span className="hint">The branch this facility is booked for. Only your branches are listed.</span>
        </div>
      ) : a.branches.length === 1 ? (
        <div className="field">
          <span className="label">Branch</span>
          <p style={{ margin: "6px 0 0", fontWeight: 600 }}>
            {def.name} <span className="mono muted">({def.code})</span>
          </p>
          <input type="hidden" name="branchCode" value={def.code} />
          <span className="hint">From your staff profile.</span>
        </div>
      ) : null}
    </div>
  );
}
