/**
 * Tamper-evident audit trail (ARAF 2.0, Phase 0). See migrations/071_audit_chain.sql.
 *
 * sealAuditChain   appends unsealed audit rows to the hash chain, one sealer at a time (advisory lock).
 * verifyAuditChain recomputes every hash in order and reports the first row that does not match.
 *
 * The canonical text of a row is produced by PostgreSQL (jsonb_strip_nulls(to_jsonb(row)) without the seal
 * columns), so sealing and verification always hash exactly the same bytes.
 */
import { createHash } from "node:crypto";
import type { Db } from "./db";
import { db, withTx } from "./db";

export const GENESIS_HASH = "0".repeat(64);
const CANON = "jsonb_strip_nulls(to_jsonb(e) - 'seal_seq' - 'prev_hash' - 'row_hash' - 'sealed_at')::text";

export const chainHash = (prev: string, canonical: string) => createHash("sha256").update(prev).update("|").update(canonical).digest("hex");

/** Seals up to `limit` rows. Returns how many were sealed. Safe to call from several workers. */
export async function sealAuditChain(now = new Date(), limit = 2000): Promise<number> {
  return withTx(async (tx) => {
    const got = (await tx.query<{ ok: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext('audit-chain-seal')) AS ok")).rows[0].ok;
    if (!got) return 0;
    const last = (await tx.query<{ seal_seq: string; row_hash: string }>("SELECT seal_seq, row_hash FROM audit_events WHERE seal_seq IS NOT NULL ORDER BY seal_seq DESC LIMIT 1")).rows[0];
    let seq = last ? Number(last.seal_seq) : 0;
    let prev = last?.row_hash ?? GENESIS_HASH;
    const rows = (await tx.query<{ id: string; canon: string }>(`SELECT e.id, ${CANON} AS canon FROM audit_events e WHERE e.seal_seq IS NULL ORDER BY e.id LIMIT $1`, [limit])).rows;
    if (!rows.length) return 0;
    const ids: string[] = [];
    const seqs: number[] = [];
    const prevs: string[] = [];
    const hashes: string[] = [];
    for (const r of rows) {
      seq++;
      const h = chainHash(prev, r.canon);
      ids.push(r.id);
      seqs.push(seq);
      prevs.push(prev);
      hashes.push(h);
      prev = h;
    }
    await tx.query(
      `UPDATE audit_events e SET seal_seq = u.seq, prev_hash = u.prev, row_hash = u.hash, sealed_at = $5
         FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::text[]) AS u(id, seq, prev, hash)
        WHERE e.id = u.id AND e.seal_seq IS NULL`,
      [ids, seqs, prevs, hashes, now],
    );
    return rows.length;
  });
}

export interface ChainCheck {
  ok: boolean;
  rowsChecked: number;
  lastSeq: number | null;
  brokenSeq: number | null;
  brokenId: number | null;
  detail: string | null;
}

/** Walks the whole chain in order. Read-only. */
export async function verifyAuditChain(q: Db = db, batch = 5000): Promise<ChainCheck> {
  let prev = GENESIS_HASH;
  let expectSeq = 1;
  let checked = 0;
  let lastSeq: number | null = null;
  for (;;) {
    const rows = (
      await q.query<{ id: string; seal_seq: string; prev_hash: string; row_hash: string; canon: string }>(
        `SELECT e.id, e.seal_seq, e.prev_hash, e.row_hash, ${CANON} AS canon FROM audit_events e WHERE e.seal_seq >= $1 ORDER BY e.seal_seq LIMIT $2`,
        [expectSeq, batch],
      )
    ).rows;
    if (!rows.length) break;
    for (const r of rows) {
      const s = Number(r.seal_seq);
      const fail = (detail: string): ChainCheck => ({ ok: false, rowsChecked: checked, lastSeq, brokenSeq: s, brokenId: Number(r.id), detail });
      if (s !== expectSeq) return { ok: false, rowsChecked: checked, lastSeq, brokenSeq: expectSeq, brokenId: null, detail: `Row ${expectSeq} of the chain is missing.` };
      if (r.prev_hash !== prev) return fail("The link to the previous row does not match.");
      if (chainHash(prev, r.canon) !== r.row_hash) return fail("The row's content does not match its recorded hash.");
      prev = r.row_hash;
      lastSeq = s;
      expectSeq++;
      checked++;
    }
  }
  return { ok: true, rowsChecked: checked, lastSeq, brokenSeq: null, brokenId: null, detail: null };
}

export async function recordChainCheck(q: Db, now: Date, c: ChainCheck, staffId: string | null) {
  await q.query(
    "INSERT INTO audit_chain_checks (checked_at, rows_checked, last_seq, ok, broken_seq, broken_id, detail, checked_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [now, c.rowsChecked, c.lastSeq, c.ok, c.brokenSeq, c.brokenId, c.detail, staffId],
  );
}

export async function chainStatus(q: Db) {
  const counts = (await q.query<{ sealed: string; unsealed: string }>("SELECT count(*) FILTER (WHERE seal_seq IS NOT NULL) AS sealed, count(*) FILTER (WHERE seal_seq IS NULL) AS unsealed FROM audit_events")).rows[0];
  const last = (await q.query<{ checked_at: Date; ok: boolean; rows_checked: string; detail: string | null; broken_seq: string | null }>("SELECT checked_at, ok, rows_checked, detail, broken_seq FROM audit_chain_checks ORDER BY id DESC LIMIT 1")).rows[0] ?? null;
  return { sealed: Number(counts.sealed), unsealed: Number(counts.unsealed), last };
}
