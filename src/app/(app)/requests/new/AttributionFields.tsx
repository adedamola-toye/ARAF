import { DAO_CODE_HINT } from "@/lib/dao";

export interface Attribution {
  daoCode: string | null;
  branches: { code: string; name: string; isDefault: boolean }[];
}

/**
 * Booking attribution at the start of a request. The DAO Code comes from the staff directory when it has one
 * (shown, not editable); otherwise the originator types it. Branch: chosen automatically with one branch,
 * picked from the originator's own branches with several. The server checks both again.
 */
export function AttributionFields({ a }: { a: Attribution }) {
  const def = a.branches.find((b) => b.isDefault) ?? a.branches[0];
  return (
    <div className="grid-2" style={{ maxWidth: 760, alignItems: "start" }}>
      {a.daoCode ? (
        <div className="field">
          <span className="label">DAO code</span>
          <p className="mono" style={{ margin: "6px 0 0", fontWeight: 600 }}>{a.daoCode}</p>
          <span className="hint">From your staff profile. It is used to book this facility.</span>
        </div>
      ) : (
        <div className="field">
          <label htmlFor="daoCode">DAO code</label>
          <input id="daoCode" name="daoCode" required minLength={2} maxLength={30} autoComplete="off" placeholder="e.g. DAO-1001" style={{ textTransform: "uppercase" }} aria-describedby="daoCode-hint" />
          <span className="hint" id="daoCode-hint">
            {DAO_CODE_HINT}. Required before anything else; it identifies the account officer on this request.
          </span>
        </div>
      )}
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
