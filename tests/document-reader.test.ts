import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor } from "@/server/demo/scenario";
import { systemCtx } from "@/server/context";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { documentReadingView, maskLongNumbers, revealReadingNumbers, queueDocumentReading, readFacilityDocuments, requestDocumentReading } from "@/server/domain/document-reader";
import { setDocumentReaderModel, type DocumentReaderModel, type ReadInput } from "@/server/ai/document-reader-model";
import { DOCUMENT_FOLDERS, folderOf } from "@/lib/document-folders";
import { isEnabled, setSwitch, switchHistory } from "@/server/domain/switches";

async function vfCase() {
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING", (c) => {
    for (const r of Object.values(c.profiles)) {
      if (!r) continue;
      r.dsr.maxPercent = "30";
      r.minTenorMonths = 12;
      r.maxTenorMonths = 36;
    }
  }));
  return createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: 2_000_000_00, tenorMonths: 12, incomeBasisKobo: 10_000_000_00, proposedMonthlyKobo: 200_000_00 });
}

/** A fake model that records what it was sent, in order. */
function fake(opts: { fail?: (i: ReadInput) => Error | null } = {}) {
  const seen: ReadInput[] = [];
  let reviews = 0;
  const m: DocumentReaderModel = {
    async read(i) {
      const err = opts.fail?.(i);
      if (err) throw err;
      seen.push(i);
      return {
        output: {
          readable: true,
          detected_type: `Read ${i.categoryLabel}`,
          matches_category: !i.filename.includes("wrong"),
          summary: `Account 0123456789 belongs to the customer. BVN 22233344455.`,
          fields: [{ name: "Account number", value: "0123456789" }, { name: "BVN", value: "22233344455" }, { name: "Amount", value: "₦2,000,000.00" }],
          issues: [{ severity: "MEDIUM", text: "Page 2 is unsigned." }],
        },
        model: "fake",
        inputTokens: 10,
        outputTokens: 5,
      };
    },
    async review() {
      reviews++;
      return { output: { summary: "The documents agree, except one name.", findings: [{ severity: "HIGH", text: "The invoice name differs from the customer name.", documents: ["invoice.pdf"] }] }, model: "fake", inputTokens: 1, outputTokens: 1 };
    },
  };
  return { m, seen, reviews: () => reviews };
}

const on = (v: boolean) => db.query("UPDATE feature_switches SET enabled = $1 WHERE key = 'AI_DOCUMENT_READER'", [v]);
const docCount = async (id: string) => (await db.query("SELECT count(*)::int AS n FROM documents WHERE application_id = $1 AND superseded_at IS NULL AND scan_status = 'CLEAN'", [id])).rows[0].n as number;

async function readAll(id: string) {
  for (let i = 0; i < 20; i++) {
    const r = await readFacilityDocuments(systemCtx(), id);
    if (!("remaining" in r) || r.remaining === 0) return r;
  }
  throw new Error("did not finish");
}

beforeEach(async () => {
  await resetDb();
  process.env.ANTHROPIC_API_KEY = "test-placeholder";
});
afterEach(() => {
  setDocumentReaderModel(null);
  delete process.env.ANTHROPIC_API_KEY;
});

describe("AI document reader", () => {
  it("is off by default and sends nothing", async () => {
    const id = await vfCase();
    const f = fake();
    setDocumentReaderModel(f.m);
    expect(await readFacilityDocuments(systemCtx(), id)).toEqual({ skipped: "ARAF document reader is off" });
    expect(await queueDocumentReading(new Date(), async () => undefined)).toBe(0);
    expect(f.seen).toHaveLength(0);
    expect((await documentReadingView(db, id)).on).toBe(false);
  });

  it("sends nothing when no provider key is configured", async () => {
    const id = await vfCase();
    await on(true);
    delete process.env.ANTHROPIC_API_KEY;
    const f = fake();
    setDocumentReaderModel(f.m);
    expect(await readFacilityDocuments(systemCtx(), id)).toEqual({ skipped: "No AI provider key on the server" });
    expect(f.seen).toHaveLength(0);
  });

  it("reads every document one after the other in folder order, masks long numbers, then cross-checks once", async () => {
    const id = await vfCase();
    await on(true);
    const n = await docCount(id);
    expect(n).toBeGreaterThan(1);
    const f = fake();
    setDocumentReaderModel(f.m);
    const r = await readAll(id);
    expect(r).toMatchObject({ remaining: 0, reviewed: true });

    const readable = (await db.query("SELECT count(*)::int AS n FROM documents WHERE application_id = $1 AND superseded_at IS NULL AND scan_status = 'CLEAN' AND mime_type = ANY($2)", [id, ["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]])).rows[0].n;
    expect(f.seen).toHaveLength(readable);
    // One after the other, in Document Centre folder order, with positions 1..n.
    expect(f.seen.map((s) => s.position)).toEqual([...f.seen.map((s) => s.position)].sort((a, b) => a - b));
    const cats = (await db.query("SELECT d.category FROM document_readings r JOIN documents d ON d.id = r.document_id WHERE r.application_id = $1 ORDER BY r.position", [id])).rows.map((x) => x.category as string);
    const folderIdx = cats.map((c) => DOCUMENT_FOLDERS.findIndex((x) => x.code === folderOf(c)));
    expect(folderIdx).toEqual([...folderIdx].sort((a, b) => a - b));
    expect(f.seen.every((s) => s.total === n && s.facility.includes("Amount requested"))).toBe(true);

    const rows = (await db.query("SELECT * FROM document_readings WHERE application_id = $1 ORDER BY position", [id])).rows;
    expect(rows).toHaveLength(n);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("0123456789");
    expect(text).not.toContain("22233344455");
    expect(text).toContain("••••6789");
    expect(f.reviews()).toBe(1);

    // Idempotent: nothing is read or cross-checked again.
    expect(await readFacilityDocuments(systemCtx(), id)).toMatchObject({ read: 0, skipped: 0, failed: 0, reviewed: false });
    expect(f.seen).toHaveLength(readable);
    expect(f.reviews()).toBe(1);

    const v = await documentReadingView(db, id);
    expect(v).toMatchObject({ on: true, configured: true, total: n, pending: 0 });
    expect(v.review?.findings[0].severity).toBe("HIGH");
    expect((await db.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'DOCUMENTS_READ_BY_AI' AND application_id = $1", [id])).rows[0].n).toBeGreaterThan(0);
    // A reading never changes the facility or the documents.
    expect((await db.query("SELECT count(*)::int AS n FROM documents WHERE application_id = $1 AND review_status IS NOT NULL", [id])).rows[0].n).toBe(0);
  });

  it("skips files it cannot read and reads a new document when it arrives", async () => {
    const id = await vfCase();
    await on(true);
    const d = (await db.query("SELECT id FROM documents WHERE application_id = $1 AND superseded_at IS NULL AND scan_status = 'CLEAN' LIMIT 1", [id])).rows[0].id;
    await db.query("UPDATE documents SET mime_type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' WHERE id = $1", [d]);
    const f = fake();
    setDocumentReaderModel(f.m);
    await readAll(id);
    const row = (await db.query("SELECT status, skip_reason FROM document_readings WHERE document_id = $1", [d])).rows[0];
    expect(row.status).toBe("SKIPPED");
    expect(row.skip_reason).toMatch(/PDF and images only/);
    expect(f.seen.some((s) => s.mimeType.includes("word"))).toBe(false);

    // A new document: the sweep queues it and the next pass reads only it, then cross-checks again.
    const before = f.seen.length;
    await db.query(
      `INSERT INTO documents (application_id, category, slot, version_no, filename, mime_type, size_bytes, sha256, storage_key, scan_status, uploaded_at)
       SELECT application_id, 'SUPPLIER_INVOICE', 'extra', 1, 'wrong-invoice.pdf', 'application/pdf', size_bytes, sha256, storage_key, 'CLEAN', now() FROM documents WHERE application_id = $1 AND mime_type = 'application/pdf' LIMIT 1`,
      [id],
    );
    const keys: string[] = [];
    expect(await queueDocumentReading(new Date(), async (j) => void keys.push(j.key))).toBe(1);
    expect(keys[0]).toMatch(new RegExp(`^READ_DOCUMENTS:${id}:`));
    await readAll(id);
    expect(f.seen.length).toBe(before + 1);
    expect(f.seen.at(-1)!.filename).toBe("wrong-invoice.pdf");
    expect(f.reviews()).toBe(2);
    expect((await db.query("SELECT matches_category FROM document_readings r JOIN documents d ON d.id = r.document_id WHERE d.filename = 'wrong-invoice.pdf'")).rows[0].matches_category).toBe(false);
  });

  it("retries rate limits through the job, and stops retrying a document after three failures", async () => {
    const id = await vfCase();
    await on(true);
    const limited = new Anthropic.RateLimitError(429, undefined, "rate limited", new Headers());
    setDocumentReaderModel(fake({ fail: () => limited }).m);
    await expect(readFacilityDocuments(systemCtx(), id)).rejects.toBe(limited);
    expect((await db.query("SELECT count(*)::int AS n FROM document_readings WHERE application_id = $1", [id])).rows[0].n).toBe(0);

    setDocumentReaderModel(fake({ fail: () => new Error("The AI model declined to read this document.") }).m);
    for (let i = 0; i < 6; i++) await readFacilityDocuments(systemCtx(), id, 100);
    const rows = (await db.query("SELECT status, attempts FROM document_readings WHERE application_id = $1 AND status = 'FAILED'", [id])).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.attempts === 3)).toBe(true);
    expect((await documentReadingView(db, id)).pending).toBe(0);

    // An officer can ask again, which resets the failed documents.
    const queued: string[] = [];
    await requestDocumentReading(await ctxFor("rm.bola@altbank.ng"), id, async (j) => void queued.push(j.key));
    expect(queued).toHaveLength(1);
    expect((await documentReadingView(db, id)).pending).toBe(rows.length);
  });

  it("officers on the facility can reveal the full account number and BVN read from a document, audited", async () => {
    const id = await vfCase();
    await on(true);
    setDocumentReaderModel(fake().m);
    await readAll(id);
    const row = (await db.query("SELECT id, fields::text AS f, numbers_enc FROM document_readings WHERE application_id = $1 AND status = 'READ' LIMIT 1", [id])).rows[0];
    expect(row.f).not.toContain("0123456789");
    expect(row.numbers_enc).toBeTruthy();
    expect(row.numbers_enc).not.toContain("0123456789");
    // The page never receives the encrypted value.
    const v = await documentReadingView(db, id);
    expect(Object.values(v.byDocument).every((r) => r.numbers_enc === null)).toBe(true);
    expect(Object.values(v.byDocument).some((r) => r.has_numbers)).toBe(true);

    const shown = await revealReadingNumbers(await ctxFor("rm.bola@altbank.ng"), row.id);
    expect(shown).toEqual([{ name: "Account number", value: "0123456789" }, { name: "BVN", value: "22233344455" }]);
    await expect(revealReadingNumbers(await ctxFor("collections@altbank.ng"), row.id)).rejects.toThrow();
    const a = (await db.query("SELECT outcome, details FROM audit_events WHERE action = 'SENSITIVE_REVEAL' AND application_id = $1 ORDER BY occurred_at", [id])).rows;
    expect(a.map((x) => x.outcome)).toEqual(["SUCCESS", "DENIED"]);
    expect(JSON.stringify(a)).not.toContain("0123456789");
  });

  it("only officers on the facility can ask for a reading", async () => {
    const id = await vfCase();
    await on(true);
    await expect(requestDocumentReading(await ctxFor("collections@altbank.ng"), id, async () => undefined)).rejects.toThrow();
  });

  it("masks account numbers, BVNs and card numbers but keeps amounts", () => {
    expect(maskLongNumbers("NUBAN 0123456789, BVN 22233344455, card 4111111111111111, amount 2,000,000.00 on 2026-01-31")).toBe("NUBAN ••••6789, BVN ••••4455, card ••••1111, amount 2,000,000.00 on 2026-01-31");
  });
});

describe("Bank approval is the Super Admin switch", () => {
  it("turning the reader ON records the Bank's approval; it cannot be turned on without it", async () => {
    const sa = await ctxFor("superadmin@altbank.ng");
    await expect(setSwitch(sa, "AI_DOCUMENT_READER", true, "Start document reading")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(setSwitch(sa, "AI_DOCUMENT_READER", true, "Start document reading", { confirmed: false, reference: "RC/2026/041" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(setSwitch(sa, "AI_DOCUMENT_READER", true, "Start document reading", { confirmed: true, reference: "" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(setSwitch(await ctxFor("div.head@altbank.ng"), "AI_DOCUMENT_READER", true, "Start document reading", { confirmed: true, reference: "RC/2026/041" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await isEnabled(db, "AI_DOCUMENT_READER")).toBe(false);
    await setSwitch(sa, "AI_DOCUMENT_READER", true, "Start document reading", { confirmed: true, reference: "RC/2026/041" });
    expect(await isEnabled(db, "AI_DOCUMENT_READER")).toBe(true);
    const a = (await db.query("SELECT details FROM audit_events WHERE action = 'FEATURE_SWITCH_CHANGED' ORDER BY occurred_at DESC LIMIT 1")).rows[0].details;
    expect(a.bankApproval.reference).toBe("RC/2026/041");
    expect(a.bankApproval.statement).toMatch(/Anthropic/);
    expect((await switchHistory(db, "AI_DOCUMENT_READER"))[0].approval_ref).toBe("RC/2026/041");
    // Turning it OFF needs only a reason.
    await setSwitch(sa, "AI_DOCUMENT_READER", false, "Paused by the Bank");
    expect(await isEnabled(db, "AI_DOCUMENT_READER")).toBe(false);
  });
});

