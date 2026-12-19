/**
 * Live repayment preview while typing (display only; the saved assessment on the server is the record).
 * Same arithmetic as the full form's live affordability box.
 */
export function previewMonthly(p: { requestedKobo: number | null; depositKobo: number | null; tenor: number | null; ratePercent: string | null; rateConvention: string | null }): number | null {
  const net = p.requestedKobo !== null ? p.requestedKobo - (p.depositKobo ?? 0) : null;
  const rate = p.ratePercent !== null ? Number(p.ratePercent) : null;
  if (rate === null || !Number.isFinite(rate) || p.rateConvention === null || net === null || net <= 0 || !p.tenor || p.tenor <= 0) return null;
  if (p.rateConvention === "REDUCING_BALANCE") {
    const r = rate / 100 / 12;
    return r === 0 ? net / p.tenor : (net * r) / (1 - Math.pow(1 + r, -p.tenor));
  }
  const profit = p.rateConvention === "FLAT_PER_ANNUM" ? net * (rate / 100) * (p.tenor / 12) : p.rateConvention === "FLAT_PER_MONTH" ? net * (rate / 100) * p.tenor : net * (rate / 100);
  return (net + profit) / p.tenor;
}

/** Tenor choices within the product's limits: every 3 months, plus the minimum and maximum. */
export function tenorChoices(min: number | null, max: number | null): number[] {
  const lo = Math.max(1, min ?? 1);
  const hi = max ?? 12;
  const out = new Set<number>([lo, hi]);
  for (let m = 3; m <= hi; m += 3) if (m >= lo) out.add(m);
  return [...out].filter((m) => m >= lo && m <= hi).sort((a, b) => a - b).slice(0, 8);
}
