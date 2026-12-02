import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor } from "@/server/demo/scenario";
import { auditOutsideTx } from "@/server/audit";
import { sealAuditChain, verifyAuditChain } from "@/server/audit-chain";
import { enqueueJob, runJobs } from "@/server/autopilot";
import { registerAutopilotHandlers } from "@/server/autopilot/handlers";

registerAutopilotHandlers();

async function writeEvents(n: number) {
  const ctx = await ctxFor("superadmin@altbank.ng");
  for (let i = 0; i < n; i++) await auditOutsideTx(ctx, { action: "TEST_EVENT", details: { i, note: `event ${i}` } });
}
async function tamper(sql: string, params: unknown[] = []) {
  await db.query("ALTER TABLE audit_events DISABLE TRIGGER audit_events_no_update");
  try {
    await db.query(sql, params);
  } finally {
    await db.query("ALTER TABLE audit_events ENABLE TRIGGER audit_events_no_update");
  }
}

beforeEach(async () => {
  await resetDb();
});

describe("tamper-evident audit trail", () => {
  it("seals every row into one chain and verifies it", async () => {
    await writeEvents(5);
    await sealAuditChain(new Date());
    expect((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE seal_seq IS NULL")).rows[0].n).toBe(0);
    await writeEvents(3); // rows added later continue the same chain
    await sealAuditChain(new Date());
    const c = await verifyAuditChain();
    expect(c.ok).toBe(true);
    expect(c.rowsChecked).toBe((await db.query("SELECT count(*)::int AS n FROM audit_events")).rows[0].n);
  });

  it("sealing is the only update allowed, and only once", async () => {
    await writeEvents(2);
    await sealAuditChain(new Date());
    const id = (await db.query("SELECT id FROM audit_events WHERE action = 'TEST_EVENT' ORDER BY id LIMIT 1")).rows[0].id;
    await expect(db.query("UPDATE audit_events SET reason = 'changed' WHERE id = $1", [id])).rejects.toThrow(/append-only/);
    await expect(db.query("UPDATE audit_events SET row_hash = 'x' WHERE id = $1", [id])).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM audit_events WHERE id = $1", [id])).rejects.toThrow(/append-only/);
  });

  it("detects a changed row and a removed row", async () => {
    await writeEvents(6);
    await sealAuditChain(new Date());
    const rows = (await db.query("SELECT id, seal_seq FROM audit_events WHERE action = 'TEST_EVENT' ORDER BY seal_seq")).rows;
    await tamper("UPDATE audit_events SET details = '{\"i\": 99}'::jsonb WHERE id = $1", [rows[2].id]);
    const changed = await verifyAuditChain();
    expect(changed).toMatchObject({ ok: false, brokenSeq: Number(rows[2].seal_seq), detail: expect.stringMatching(/content does not match/) });
    await resetDb();
    await writeEvents(6);
    await sealAuditChain(new Date());
    const again = (await db.query("SELECT id, seal_seq FROM audit_events WHERE action = 'TEST_EVENT' ORDER BY seal_seq")).rows;
    await tamper("DELETE FROM audit_events WHERE id = $1", [again[3].id]);
    expect(await verifyAuditChain()).toMatchObject({ ok: false, brokenSeq: Number(again[3].seal_seq), detail: expect.stringMatching(/missing/) });
  });

  it("the daily check records its result and raises an alert when the chain is broken", async () => {
    await writeEvents(3);
    await sealAuditChain(new Date());
    await enqueueJob(db, { kind: "AUDIT_CHAIN_VERIFY", key: "AUDIT_CHAIN_VERIFY:test-1", runAt: new Date() });
    await runJobs(new Date());
    expect((await db.query("SELECT ok FROM audit_chain_checks ORDER BY id DESC LIMIT 1")).rows[0].ok).toBe(true);
    const victim = (await db.query("SELECT id FROM audit_events WHERE action = 'TEST_EVENT' ORDER BY seal_seq LIMIT 1")).rows[0].id;
    await tamper("UPDATE audit_events SET action = 'FORGED' WHERE id = $1", [victim]);
    await enqueueJob(db, { kind: "AUDIT_CHAIN_VERIFY", key: "AUDIT_CHAIN_VERIFY:test-2", runAt: new Date() });
    await runJobs(new Date());
    expect((await db.query("SELECT ok FROM audit_chain_checks ORDER BY id DESC LIMIT 1")).rows[0].ok).toBe(false);
    expect((await db.query("SELECT kind FROM autopilot_alerts WHERE resolved_at IS NULL")).rows).toEqual([{ kind: "AUDIT_CHAIN" }]);
  });
});
