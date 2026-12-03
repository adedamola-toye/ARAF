/** Branch Code: entered by the originator at the start of a request. Shared by browser and server. */
export const BRANCH_CODE_HINT = "The branch this facility is booked for, e.g. 0012";

/** Upper-cases and trims; leading zeros are kept. Returns null when the value is not a plausible branch code. */
export function normaliseBranchCode(raw: string | null | undefined): string | null {
  const v = String(raw ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9]{1,12}$/.test(v) ? v : null;
}

export const BRANCH_CODE_MESSAGE = "Enter the Branch Code (up to 12 letters or digits, leading zeros kept).";
