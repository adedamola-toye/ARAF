/**
 * Platform limit (Dec 2026): no transaction above ₦50,000,000 is processed on ARAF, whatever the product,
 * approval policy or configuration. Checked at draft, submission, product configuration, booking and payment.
 */
export const PLATFORM_MAX_KOBO = 5_000_000_000;
export const PLATFORM_MAX_MESSAGE = "ARAF does not process transactions above ₦50,000,000.00.";
export const overPlatformMax = (kobo: number | null | undefined) => typeof kobo === "number" && kobo > PLATFORM_MAX_KOBO;

/**
 * Only WakeelBoost may be requested at exactly ₦50,000,000; every other product must be below it (Dec 2026).
 */
export const BELOW_MAX_MESSAGE = "Only WakeelBoost can be requested at ₦50,000,000.00. Other products must be below ₦50,000,000.00.";
export const atOrOverRetailMax = (kobo: number | null | undefined) => typeof kobo === "number" && kobo >= PLATFORM_MAX_KOBO;

/**
 * Product maximums set by the bank (Dec 2026): Vendor Financing up to ₦20,000,000; WakeelBoost up to ₦50,000,000.
 * They hold whatever a product setting says: a higher configured maximum is read as this one, and a setting above
 * it cannot be proposed or published.
 */
export const PRODUCT_MAX_KOBO: Record<string, { kobo: number; label: string; name: string }> = {
  VENDOR_FINANCING: { kobo: 2_000_000_000, label: "₦20,000,000.00", name: "Vendor Financing" },
  WAKEELBOOST: { kobo: 5_000_000_000, label: "₦50,000,000.00", name: "WakeelBoost" },
};
export const productMaxMessage = (code: string) => {
  const m = PRODUCT_MAX_KOBO[code];
  return m ? `The maximum for ${m.name} is ${m.label}.` : PLATFORM_MAX_MESSAGE;
};
/** The configured maximum, held to the product maximum when there is one. */
export const capToProductMax = (code: string, kobo: number | null | undefined) => {
  const m = PRODUCT_MAX_KOBO[code];
  if (!m || kobo === null || kobo === undefined) return kobo ?? null;
  return Math.min(kobo, m.kobo);
};
