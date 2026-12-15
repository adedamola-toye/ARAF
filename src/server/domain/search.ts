/**
 * Top-bar search: find a request by reference or customer name. Only requests the person may open are returned
 * (the same case-access rule as the request page), so the search never reveals that a request exists.
 */
import type { Db } from "../db";
import { caseAccess } from "./access";

export interface SearchHit {
  id: string;
  ref: string;
  customer_name: string | null;
  product_label: string | null;
  stage: string;
  requested_amount_kobo: string | null;
  updated_at: Date;
  legacy_ref: string | null;
}

export async function searchRequests(q: Db, staffId: string, raw: string, limit = 25): Promise<SearchHit[]> {
  const term = raw.trim().slice(0, 80);
  if (term.length < 2) return [];
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const candidates = (
    await q.query<SearchHit>(
      `SELECT id, ref, customer_name, product_label, stage, requested_amount_kobo, updated_at,
              originator->>'legacyRef' AS legacy_ref
         FROM applications
        WHERE ref ILIKE $1 OR originator->>'legacyRef' ILIKE $1 OR customer_name ILIKE $1
        ORDER BY (upper(ref) = upper($2)) DESC, updated_at DESC LIMIT 200`,
      [like, term],
    )
  ).rows;
  const out: SearchHit[] = [];
  for (const c of candidates) {
    if ((await caseAccess(q, staffId, c.id)).canView) out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
