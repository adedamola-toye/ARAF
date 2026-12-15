/**
 * Indicina business checks (CAC, TIN, BVN identity, credit bureau) for business requests, run against the labelled
 * Spool stand-in. The checks inform the credit decision; open or flagged items need the reviewer's recorded reason.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db, withTx } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, openTaskOf } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, driveBusinessReview, driveCredit, INITIATORS, passRetailCreditChecks, syntheticConfig } from "@/server/demo/retail-scenario";
import { submitApplication } from "@/server/domain/workflow";
import { encryptField } from "@/server/crypto";
import { setIndicinaFetchForTests } from "@/server/integrations/indicina/client";
import { indicinaFixtureFetch, resetIndicinaFixtures } from "@/server/integrations/indicina/fixtures";
import {
  acknowledgeBusinessChecks,
  businessChecksFor,
  evaluateBureau,
  evaluateTin,
  nameMatchShare,
  openItems,
  processBusinessChecks,
  rerunBusinessCheck,
  scheduleBusinessChecks,
} from "@/server/domain/business-checks";

const N = (n: number) => n * 100;
const ENV = ["INDICINA_ENABLED", "INDICINA_MODE"];
const saved: Record<string, string | undefined> = {};

const net = { calls: [] as { method: string; path: string; key: string | null }[], faults: [] as { path: RegExp; status: number }[] };
async function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  const method = (init.method ?? "GET").toUpperCase();
  const key = ((init.headers ?? {}) as Record<string, string>)["Idempotency-Key"] ?? null;
  net.calls.push({ method, path: u.pathname, key });
  const f = net.faults.findIndex((x) => x.path.test(u.pathname));
  if (f >= 0) {
    const { status } = net.faults.splice(f, 1)[0];
    return new Response(JSON.stringify({ statusCode: status, message: "Provider could not complete the check", error: "Bad Gateway" }), { status });
  }
  return indicinaFixtureFetch(url, init);
}
const calls = (re: RegExp) => net.calls.filter((c) => c.method === "POST" && re.test(c.path));

beforeEach(async () => {
  await resetDb();
  for (const k of ENV) saved[k] = process.env[k];
  process.env.INDICINA_ENABLED = "true";
  resetIndicinaFixtures();
  net.calls = [];
  net.faults = [];
  setIndicinaFetchForTests(fakeFetch);
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
});
afterEach(() => {
  setIndicinaFetchForTests(null);
  for (const k of ENV) (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]));
});

const LATER = (min: number) => new Date(Date.now() + min * 60_000);
async function runWorker(times = 4) {
  for (let i = 0; i < times; i++) await processBusinessChecks(LATER(10 + i * 30));
}

/** A business request, optionally with a different RC number or director BVNs, submitted. */
async function businessCase(o: { type?: "ENTERPRISE" | "LIMITED"; rc?: string; directorBvns?: string[] } = {}) {
  const type = o.type ?? "ENTERPRISE";
  const id = await createRetailCase({
    channel: "RM",
    product: "VENDOR_FINANCING",
    profile: "BUSINESS_OWNER",
    type,
    amountKobo: N(2_000_000),
    tenorMonths: 12,
    incomeBasisKobo: N(10_000_000),
    proposedMonthlyKobo: N(200_000),
    data: o.rc ? { registrationNumber: o.rc } : undefined,
    submit: false,
  });
  if (o.directorBvns) {
    const v = (await db.query("SELECT id FROM application_versions WHERE application_id = $1 ORDER BY version_no DESC LIMIT 1", [id])).rows[0].id;
    await db.query("DELETE FROM application_directors WHERE version_id = $1", [v]).catch(() => undefined);
    for (const [i, b] of o.directorBvns.entries())
      await db.query("INSERT INTO application_directors (version_id, position, full_name, bvn_enc, bvn_last4) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (version_id, position) DO UPDATE SET full_name = EXCLUDED.full_name, bvn_enc = EXCLUDED.bvn_enc, bvn_last4 = EXCLUDED.bvn_last4", [
        v,
        i + 1,
        i === 0 ? "Director One" : `Director ${["Two", "Three"][i - 1]}`,
        encryptField(b),
        b.slice(-4),
      ]);
  }
  const ctx = await ctxFor(INITIATORS.RM);
  await passRetailCreditChecks(ctx, id);
  await submitApplication(ctx, id, randomUUID());
  return id;
}

describe("Indicina business checks", () => {
  it("are off unless switched on", async () => {
    process.env.INDICINA_ENABLED = "false";
    const id = await businessCase();
    expect(await businessChecksFor(db, id)).toEqual([]);
  });

  it("an enterprise gets CAC, TIN, proprietor BVN identity and bureau; results stay non-personal and encrypted; nothing is run twice", async () => {
    const id = await businessCase();
    const scheduled = await businessChecksFor(db, id);
    expect(scheduled.map((c) => `${c.check_type}:${c.subject}:${c.status}`).sort()).toEqual(["BVN_IDENTITY:PROPRIETOR:PENDING", "CAC:BUSINESS:PENDING", "CREDIT_BUREAU:PROPRIETOR:PENDING", "TIN:BUSINESS:PENDING"]);
    expect(calls(/./)).toHaveLength(0); // nothing is sent during submission
    await runWorker();
    const done = await businessChecksFor(db, id);
    expect(done.every((c) => c.status === "COMPLETED" && c.source === "FIXTURE")).toBe(true);
    expect(openItems(done)).toEqual([]);
    const bvn = done.find((c) => c.check_type === "BVN_IDENTITY")!;
    expect(bvn.summary).toEqual({ nameMatches: true, watchListed: false });
    expect(JSON.stringify(done.map((c) => [c.summary, c.findings]))).not.toMatch(/01234567890|1985-06-01/); // no BVN or date of birth readable
    expect(done.find((c) => c.check_type === "CREDIT_BUREAU")!.summary).toMatchObject({ accountsInBadStanding: 0 });
    const raw = (await db.query("SELECT payload_enc FROM business_checks WHERE id = $1", [bvn.id])).rows[0].payload_enc;
    expect(raw).not.toMatch(/AMINA|1985/);
    // One session per subject; every POST carries an Idempotency-Key.
    expect(calls(/\/spool-sessions$/)).toHaveLength(2);
    expect(net.calls.filter((c) => c.method === "POST" && c.path.includes("spool-sessions")).every((c) => !!c.key)).toBe(true);
    const before = net.calls.length;
    await runWorker();
    expect(net.calls.length).toBe(before);
    expect((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE application_id = $1 AND action = 'BUSINESS_CHECK_COMPLETED'", [id])).rows[0].n).toBe(4);
    expect((await db.query("SELECT count(*)::int AS n FROM indicina_api_calls WHERE application_id = $1 AND billable", [id])).rows[0].n).toBe(4);
  });

  it("flags an inactive company, a watch-listed director and accounts in bad standing; the credit reviewer must record why before approving", async () => {
    const id = await businessCase({ type: "LIMITED", rc: "RC765111", directorBvns: ["22200000099", "22200000155"] });
    await runWorker();
    const rows = await businessChecksFor(db, id);
    const open = openItems(rows);
    expect(open.join(" | ")).toMatch(/status at CAC is INACTIVE/);
    expect(open.join(" | ")).toMatch(/BVN identity \(Director 1: Director One\): The BVN is on a watch list/);
    expect(open.join(" | ")).toMatch(/Credit bureau \(Director 2: Director Two\): .*2 accounts in bad standing/);
    await driveBusinessReview(id);
    await expect(driveCredit(id)).rejects.toThrow(/Business checks need attention/);
    const t = (await openTaskOf(id))!;
    expect(t.stage).toBe("FIRST_CREDIT_REVIEW");
    // Only the reviewer holding the request can record the reason.
    await expect(acknowledgeBusinessChecks(await ctxFor(INITIATORS.RM), id, "The company was reactivated last week; evidence on file.")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const holder = (await db.query("SELECT email FROM staff WHERE id = $1", [t.assignee_id])).rows[0].email;
    await expect(acknowledgeBusinessChecks(await ctxFor(holder), id, "too short")).rejects.toThrow(/reason/);
    await acknowledgeBusinessChecks(await ctxFor(holder), id, "CAC reactivation certificate dated this week is on file; director exposure is restructured and current.");
    await driveCredit(id);
    expect((await openTaskOf(id))?.stage).not.toBe("FIRST_CREDIT_REVIEW");
    const ack = (await db.query("SELECT open_items FROM business_check_acknowledgements WHERE application_id = $1", [id])).rows[0];
    expect(ack.open_items).toEqual(open);
  });

  it("a record CAC cannot find is a completed check with a high finding; an OTP request waits for the customer and can be run again", async () => {
    const id = await businessCase({ type: "LIMITED", rc: "RC765000", directorBvns: ["22200000188"] });
    await runWorker();
    const rows = await businessChecksFor(db, id);
    const cac = rows.find((c) => c.check_type === "CAC")!;
    expect(cac).toMatchObject({ status: "COMPLETED", summary: { found: false } });
    expect(cac.findings![0]).toMatchObject({ level: "HIGH", text: "No company with this RC number was found at CAC." });
    const bvn = rows.find((c) => c.check_type === "BVN_IDENTITY")!;
    expect(bvn).toMatchObject({ status: "NEEDS_CUSTOMER", error_category: "OTP_REQUIRED" });
    await expect(rerunBusinessCheck(await ctxFor(INITIATORS.RM), bvn.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await rerunBusinessCheck(await ctxFor("superadmin@altbank.ng"), bvn.id);
    const again = (await businessChecksFor(db, id)).find((c) => c.check_type === "BVN_IDENTITY")!;
    expect(again.id).not.toBe(bvn.id);
    expect(again.status).toBe("PENDING");
  });

  it("a provider failure is retried with the same Idempotency-Key (no second charge)", async () => {
    net.faults.push({ path: /\/identity\/cac-premium$/, status: 502 });
    const id = await businessCase();
    await runWorker(1);
    expect((await businessChecksFor(db, id)).find((c) => c.check_type === "CAC")!.status).toBe("PENDING");
    await runWorker();
    expect((await businessChecksFor(db, id)).find((c) => c.check_type === "CAC")!.status).toBe("COMPLETED");
    const keys = calls(/\/identity\/cac-premium$/).map((c) => c.key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("a changed RC number is checked again; unchanged checks are kept", async () => {
    const id = await businessCase();
    await runWorker();
    const first = await businessChecksFor(db, id);
    const v = (await db.query("SELECT current_version_id FROM applications WHERE id = $1", [id])).rows[0].current_version_id;
    await db.query("UPDATE application_versions SET data = jsonb_set(data, '{registrationNumber}', '\"BN654321\"') WHERE id = $1", [v]);
    await withTx(async (tx) => scheduleBusinessChecks(tx, await ctxFor(INITIATORS.RM), id));
    const now = await businessChecksFor(db, id);
    expect(now.filter((c) => c.subject === "BUSINESS").every((c) => c.status === "PENDING" && !first.some((f) => f.id === c.id))).toBe(true);
    expect(now.filter((c) => c.subject === "PROPRIETOR").map((c) => c.id).sort()).toEqual(first.filter((c) => c.subject === "PROPRIETOR").map((c) => c.id).sort());
  });
});

describe("business check rules", () => {
  it("match names regardless of order, case and company suffixes", () => {
    expect(nameMatchShare("AMINA FABRICS LIMITED", "Amina Fabrics Ltd")).toBe(1);
    expect(nameMatchShare("Bello Amina", "AMINA BELLO")).toBe(1);
    expect(nameMatchShare("UNRELATED HOLDINGS", "Amina Fabrics")).toBe(0);
  });
  it("compare the TIN by digits and never treat a missing field as clean", () => {
    expect(evaluateTin({ tin: "12345678-0001" }, "123456780001").findings[0].level).toBe("LOW");
    expect(evaluateTin({ tin: "99999999-0001" }, "12345678-0001").findings[0].level).toBe("HIGH");
    expect(evaluateTin({}, "12345678-0001").findings[0].level).toBe("WATCH");
  });
  it("read the documented bureau summary per bureau", () => {
    const r = evaluateBureau([
      { source: "first_central", status: "completed", report: { noHit: false, numberOfAccountsInBadStanding: 2 } },
      { source: "crc", status: "completed", report: { noHit: true, numberOfAccountsInBadStanding: 0 } },
      { source: "credit_registry", status: "failed", report: null },
    ]);
    expect(r.summary.accountsInBadStanding).toBe(2);
    expect(r.findings.map((f) => f.level)).toEqual(["HIGH", "LOW", "WATCH"]);
    expect(evaluateBureau([]).findings[0].level).toBe("WATCH");
  });
});
