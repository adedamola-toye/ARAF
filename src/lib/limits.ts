/**
 * Platform limit (Dec 2026): no transaction above ₦50,000,000 is processed on ARAF, whatever the product,
 * approval policy or configuration. Checked at draft, submission, product configuration, booking and payment.
 */
export const PLATFORM_MAX_KOBO = 5_000_000_000;
export const PLATFORM_MAX_MESSAGE = "ARAF does not process transactions above ₦50,000,000.00.";
export const overPlatformMax = (kobo: number | null | undefined) => typeof kobo === "number" && kobo > PLATFORM_MAX_KOBO;
