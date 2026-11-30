/**
 * Core Banking boundary. ARAF MUST NOT CONNECT TO CORE BANKING (ARAF 2.0, section 19).
 *
 * ARAF prepares transactions; authorised Operations staff execute them manually in the separate Core Banking
 * environment under the Bank's own controls. There is no Core Banking client, adapter, booking, transfer, debit,
 * balance enquiry or automatic confirmation anywhere in ARAF, and none may be added. Repayments and payments are
 * recorded in ARAF only as manual entries with evidence.
 *
 * tests/core-banking-boundary.test.ts fails the build if a Core Banking client or an unreviewed outbound network
 * call appears in the server code.
 */
import type { Db } from "../db";

export interface IntegrationStatus {
  code: string;
  name: string;
  status: "NOT_CONNECTED";
  last_sync_at: null;
  note: string;
}

export const CORE_BANKING_STATUS: IntegrationStatus = {
  code: "CBS",
  name: "Core banking system",
  status: "NOT_CONNECTED",
  last_sync_at: null,
  note: "Not connected, by design. Operations books facilities and makes payments in Core Banking; ARAF records the references and evidence.",
};

/** Always NOT_CONNECTED, whatever any stored setting says. Kept async for existing callers. */
export async function cbsStatus(_q?: Db): Promise<IntegrationStatus> {
  return CORE_BANKING_STATUS;
}
