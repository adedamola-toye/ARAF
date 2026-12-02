import { beforeEach, describe, expect, it } from "vitest";
import { db, withTx } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { dispatchEvents, emitFacilityEvent, enqueueJob, registerHandler, retryJob, runAutopilot, runJobs, sweepStalledFacilities, STALL_GRACE_MS } from "@/server/autopilot";
import { registerAutopilotHandlers } from "@/server/autopilot/handlers";

const MIN = 60_000;
const later = (ms: number) => new Date(Date.now() + ms);
const vfCase = async () => {
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING", (c) => {
    for (const r of Object.values(c.profiles)) {
      if (!r) continue;
      r.dsr.maxPercent = "30";
      r.minTenorMonths = 12;
      r.maxTenorMonths = 36;
    }
  }));
  return createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: 2_000_000_00, tenorMonths: 12, incomeBasisKobo: 10_000_000_00, proposedMonthlyKobo: 200_000_00 });
};
const jobs = async (kind: string) => (await db.query("SELECT * FROM autopilot_jobs WHERE kind = $1 ORDER BY created_at", [kind])).rows;

// Test handlers: a flaky one (fails a set number of times) and a counting one with an idempotent side effect.
const flaky = { failures: 0, calls: 0 };
const counted = { calls: 0 };
registerHandler({ kind: "TEST_FLAKY", label: "Test flaky", maxAttempts: 3, async run() { flaky.calls++; if (flaky.calls <= flaky.failures) throw new Error(`boom ${flaky.calls}`); return { ok: true }; } });
registerHandler({
  kind: "TEST_COUNT",
  label: "Test count",
  async run(_ctx, job) {
    counted.calls++;
    await db.query("INSERT INTO notifications (recipient_id, kind, title, body, dedupe_key, created_at) SELECT id, 'TEST', 't', 'b', $1, now() FROM staff WHERE email = 'superadmin@altbank.ng' ON CONFLICT DO NOTHING", [job.idempotency_key]);
    return {};
  },
});
registerAutopilotHandlers();

beforeEach(async () => {
  await resetDb();
  flaky.failures = 0;
  flaky.calls = 0;
  counted.calls = 0;
});

describe("ARAF Autopilot", () => {
  it("records a facility event with each stage change and turns it into exactly one job", async () => {
    const id = await vfCase();
    const ev = (await db.query("SELECT event, stage FROM facility_events WHERE application_id = $1 ORDER BY id", [id])).rows;
    expect(ev.at(-1)).toMatchObject({ event: "STAGE_CHANGED", stage: (await openTaskOf(id)).stage });
    await dispatchEvents(new Date());
    await dispatchEvents(new Date()); // already dispatched: no second job
    const owner = await jobs("OWNER_CHECK");
    expect(owner).toHaveLength(ev.length);
    await runJobs(new Date(), 50);
    const done = (await jobs("OWNER_CHECK")).at(-1);
    expect(done.status).toBe("SUCCEEDED");
    expect(done.result).toMatchObject({ owner: (await openTaskOf(id)).email });
    expect((await db.query("SELECT outcome FROM autopilot_job_attempts WHERE job_id = $1", [done.id])).rows).toEqual([{ outcome: "SUCCEEDED" }]);
  });

  it("a rolled-back change leaves no event behind", async () => {
    const id = await vfCase();
    const before = (await db.query("SELECT count(*)::int AS n FROM facility_events")).rows[0].n;
    await expect(
      withTx(async (tx) => {
        await emitFacilityEvent(tx, { applicationId: id, event: "STAGE_CHANGED", stage: "X", at: new Date() });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect((await db.query("SELECT count(*)::int AS n FROM facility_events")).rows[0].n).toBe(before);
  });

  it("retries a failing job with backoff, then marks it dead, raises one alert and tells Super Admins", async () => {
    flaky.failures = 99;
    const jobId = await enqueueJob(db, { kind: "TEST_FLAKY", key: "flaky-1", runAt: new Date() });
    await runJobs(new Date());
    let j = (await jobs("TEST_FLAKY"))[0];
    expect(j).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(j.next_run_at.getTime()).toBeGreaterThan(Date.now());
    await runJobs(later(2 * MIN));
    await runJobs(later(10 * MIN));
    j = (await jobs("TEST_FLAKY"))[0];
    expect(j).toMatchObject({ status: "DEAD", attempts: 3 });
    expect((await db.query("SELECT outcome FROM autopilot_job_attempts WHERE job_id = $1 ORDER BY attempt", [jobId])).rows.map((r) => r.outcome)).toEqual(["FAILED", "FAILED", "FAILED"]);
    expect((await db.query("SELECT kind FROM autopilot_alerts WHERE job_id = $1 AND resolved_at IS NULL", [jobId])).rows).toEqual([{ kind: "JOB_DEAD" }]);
    expect((await db.query("SELECT count(*)::int AS n FROM notifications WHERE kind = 'AUTOPILOT_JOB_DEAD'")).rows[0].n).toBeGreaterThan(0);
    // Running again does nothing to a dead job.
    await runJobs(later(60 * MIN));
    expect(flaky.calls).toBe(3);
    // A non-admin cannot restart it; a Super Admin can, with a reason, and the alert closes.
    await expect(retryJob(await ctxFor("rm.bola@altbank.ng"), jobId, "try again")).rejects.toThrow(/Super Admin/);
    flaky.failures = 0;
    await retryJob(await ctxFor("superadmin@altbank.ng"), jobId, "Upstream fixed");
    await runJobs(later(61 * MIN));
    expect((await jobs("TEST_FLAKY"))[0].status).toBe("SUCCEEDED");
    expect((await db.query("SELECT resolved_at FROM autopilot_alerts WHERE job_id = $1", [jobId])).rows[0].resolved_at).not.toBeNull();
  });

  it("enqueuing the same key twice creates one job, and its side effect happens once", async () => {
    const a = await enqueueJob(db, { kind: "TEST_COUNT", key: "same-key", runAt: new Date() });
    const b = await enqueueJob(db, { kind: "TEST_COUNT", key: "same-key", runAt: new Date() });
    expect(a).toBe(b);
    await Promise.all([runJobs(new Date()), runJobs(new Date())]); // two workers at once
    expect(counted.calls).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM notifications WHERE dedupe_key = 'same-key'")).rows[0].n).toBe(1);
  });

  it("recovers a job whose worker died mid-run, records the interruption, and runs it again", async () => {
    const jobId = await enqueueJob(db, { kind: "TEST_COUNT", key: "crash-1", runAt: new Date() });
    // Simulate a worker that claimed the job and died: RUNNING with an expired lease.
    await db.query("UPDATE autopilot_jobs SET status = 'RUNNING', attempts = 1, lease_until = $2 WHERE id = $1", [jobId, new Date(Date.now() - MIN)]);
    await runJobs(new Date());
    const r = await runJobs(later(2 * MIN));
    expect(r.succeeded + counted.calls).toBeGreaterThan(0);
    expect((await jobs("TEST_COUNT"))[0].status).toBe("SUCCEEDED");
    expect((await db.query("SELECT outcome FROM autopilot_job_attempts WHERE job_id = $1 ORDER BY attempt", [jobId])).rows.map((x) => x.outcome)).toEqual(["INTERRUPTED", "SUCCEEDED"]);
  });

  it("flags a facility with no owner and clears the alert when it has one again", async () => {
    const id = await vfCase();
    const t = await openTaskOf(id);
    await runAutopilot(new Date()); // dispatch and run the owner checks so no job is outstanding
    await db.query("UPDATE tasks SET assignee_id = NULL WHERE id = $1", [t.id]);
    await db.query("UPDATE applications SET updated_at = $2 WHERE id = $1", [id, new Date(Date.now() - STALL_GRACE_MS - MIN)]);
    expect((await sweepStalledFacilities(new Date())).flagged).toBe(1);
    expect((await sweepStalledFacilities(new Date())).flagged).toBe(0); // one alert, not one per sweep
    expect((await db.query("SELECT kind FROM autopilot_alerts WHERE application_id = $1 AND resolved_at IS NULL", [id])).rows).toEqual([{ kind: "UNASSIGNED" }]);
    await db.query("UPDATE tasks SET status = 'CANCELLED' WHERE id = $1", [t.id]);
    await db.query("UPDATE autopilot_alerts SET resolved_at = now() WHERE application_id = $1", [id]);
    await db.query("DELETE FROM autopilot_alerts WHERE application_id = $1", [id]);
    expect((await sweepStalledFacilities(new Date())).flagged).toBe(1);
    expect((await db.query("SELECT kind FROM autopilot_alerts WHERE application_id = $1 AND resolved_at IS NULL", [id])).rows).toEqual([{ kind: "STALLED" }]);
    await db.query("UPDATE tasks SET status = 'OPEN', assignee_id = $2 WHERE id = $1", [t.id, t.assignee_id]);
    expect((await sweepStalledFacilities(new Date())).resolved).toBe(1);
  });
});
