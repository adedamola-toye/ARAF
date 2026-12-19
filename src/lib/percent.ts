/** A stored percentage ("6.1500") as staff read it ("6.15"). Non-numbers pass through unchanged. */
export function pct(p: string | number | null | undefined): string {
  if (p === null || p === undefined || p === "") return "—";
  const n = Number(p);
  return Number.isFinite(n) ? String(n) : String(p);
}
