/**
 * AI document reader.
 *
 * ARAF reads every current, virus-clean document on a facility one after the other, in Document Centre order
 * (Origination, KYC, invoices, statements…), then checks the documents against each other and against the
 * request. Each reading says what the document appears to be, whether it matches the category it was uploaded
 * under, the key details on it and anything that looks wrong.
 *
 * Readings are suggestions for officers. They never verify or reject a document, change a stage, approve,
 * decline or block anything, and the screen says so. Account numbers, BVNs and other long numbers are shown with
 * their last 4 digits; the full numbers are kept encrypted and officers on the facility can reveal them (audited)
 * to check them before disbursement.
 *
 * Nothing is sent to the AI provider unless the Super Admin switch AI_DOCUMENT_READER is on and a provider key is
 * configured on the server.
 */
import { db, withTx, type Db } from "../db";
import type { Ctx } from "../context";
import { audit, auditOutsideTx } from "../audit";
import { forbidden, gate, notFound } from "../errors";
import { decryptField, encryptField } from "../crypto";
import { objectStore } from "../storage";
import { caseAccess } from "./access";
import { isEnabled } from "./switches";
import { CATEGORY_LABEL, type DocumentRow } from "./documents";
import { TERMINAL_STAGES } from "./stages";
import { DOCUMENT_FOLDERS, folderOf } from "@/lib/document-folders";
import { formatNairaKobo } from "@/lib/staff-financing";
import { documentReaderModel, readerCredentialPresent, isTransientModelError, type Reading } from "../ai/document-reader-model";

/** Formats the model can read directly. Word and Excel files are listed as not read. */
export const READABLE_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** Base64 adds a third; the provider accepts 32 MB per request. */
export const MAX_READ_BYTES = 20 * 1024 * 1024;
/** A document that fails this many times is left for the officer; it is not retried automatically. */
export const MAX_READ_ATTEMPTS = 3;
/** Documents read per job, so one job stays well inside its lease. The next job continues where it stopped. */
export const READS_PER_JOB = 4;

export interface DocumentReadingRow {
  id: string;
  document_id: string;
  position: number;
  status: "READ" | "SKIPPED" | "FAILED";
  detected_type: string | null;
  matches_category: boolean | null;
  summary: string | null;
  fields: { name: string; value: string }[];
  issues: { severity: "HIGH" | "MEDIUM" | "LOW"; text: string }[];
  skip_reason: string | null;
  attempts: number;
  read_at: Date;
  numbers_enc: string | null;
}

export interface FacilityReview {
  documents_read: number;
  summary: string;
  findings: { severity: "HIGH" | "MEDIUM" | "LOW"; text: string; documents: string[] }[];
  created_at: Date;
}

/** Cuts any run of 10 or more digits (NUBAN, BVN, card, phone) to its last 4. */
export function maskLongNumbers(s: string): string {
  return s.replace(/\d{10,}/g, (m) => `••••${m.slice(-4)}`);
}
/** The details that carry a long number (account number, BVN…), in full, for encrypted storage. */
export function numberedFields(r: Reading): { name: string; value: string }[] {
  return r.fields.filter((f) => /\d{10,}/.test(f.value.replace(/[\s-]/g, ""))).slice(0, 30).map((f) => ({ name: f.name.slice(0, 80), value: f.value.slice(0, 300) }));
}
function maskReading(r: Reading): Reading {
  return {
    ...r,
    detected_type: maskLongNumbers(r.detected_type).slice(0, 120),
    summary: maskLongNumbers(r.summary).slice(0, 2000),
    fields: r.fields.slice(0, 30).map((f) => ({ name: maskLongNumbers(f.name).slice(0, 80), value: maskLongNumbers(f.value).slice(0, 300) })),
    issues: r.issues.slice(0, 15).map((i) => ({ severity: i.severity, text: maskLongNumbers(i.text).slice(0, 500) })),
  };
}

const folderIndex = (category: string) => DOCUMENT_FOLDERS.findIndex((f) => f.code === folderOf(category));

/** Current clean documents in the order they are read: by Document Centre folder, then upload time. */
async function documentsInReadingOrder(q: Db, appId: string): Promise<DocumentRow[]> {
  const docs = (
    await q.query<DocumentRow>(
      "SELECT * FROM documents WHERE application_id = $1 AND superseded_at IS NULL AND scan_status = 'CLEAN' AND purged_at IS NULL ORDER BY uploaded_at, id",
      [appId],
    )
  ).rows;
  return docs.sort((a, b) => folderIndex(a.category) - folderIndex(b.category) || a.uploaded_at.getTime() - b.uploaded_at.getTime());
}

async function readingsFor(q: Db, appId: string): Promise<DocumentReadingRow[]> {
  return (await q.query<DocumentReadingRow>("SELECT * FROM document_readings WHERE application_id = $1 ORDER BY position", [appId])).rows;
}

const needsReading = (d: DocumentRow, r: DocumentReadingRow | undefined) => !r || (r.status === "FAILED" && r.attempts < MAX_READ_ATTEMPTS);

/** Plain facts about the request that the documents should agree with. No identifiers beyond the reference. */
async function facilityFacts(q: Db, appId: string): Promise<string> {
  const a = (
    await q.query<{ ref: string; customer_name: string | null; applicant_type: string; product_label: string | null; requested_amount_kobo: string | null; stage: string }>(
      "SELECT ref, customer_name, applicant_type, product_label, requested_amount_kobo, stage FROM applications WHERE id = $1",
      [appId],
    )
  ).rows[0];
  if (!a) return "";
  return [
    `Reference: ${a.ref}`,
    `Customer: ${a.customer_name ?? "not yet entered"}`,
    `Customer type: ${a.applicant_type.toLowerCase()}`,
    `Product: ${a.product_label ?? "not yet chosen"}`,
    `Amount requested: ${a.requested_amount_kobo ? formatNairaKobo(a.requested_amount_kobo) : "not yet entered"}`,
  ].join("\n");
}

/** Whether the reader may send documents now. */
export async function readerAvailable(q: Db = db): Promise<{ on: boolean; configured: boolean }> {
  return { on: await isEnabled(q, "AI_DOCUMENT_READER"), configured: readerCredentialPresent() };
}

/**
 * Reads the facility's unread documents in order (at most `limit` in this call), then, once every document has
 * been read, checks them against each other. Returns what happened. Safe to call repeatedly: a document already
 * read or skipped is never sent again.
 */
export async function readFacilityDocuments(ctx: Ctx, appId: string, limit = READS_PER_JOB) {
  const avail = await readerAvailable();
  if (!avail.on) return { skipped: "ARAF document reader is off" };
  if (!avail.configured) return { skipped: "No AI provider key on the server" };

  const model = documentReaderModel();
  const docs = await documentsInReadingOrder(db, appId);
  const existing = new Map((await readingsFor(db, appId)).map((r) => [r.document_id, r]));
  const todo = docs.filter((d) => needsReading(d, existing.get(d.id)));
  const facts = await facilityFacts(db, appId);
  let read = 0, skipped = 0, failed = 0;

  for (const d of todo.slice(0, limit)) {
    const position = docs.indexOf(d) + 1;
    const save = (r: { status: "READ" | "SKIPPED" | "FAILED"; reading?: Reading; numbers?: { name: string; value: string }[]; skipReason?: string; model?: string; inputTokens?: number; outputTokens?: number }) =>
      db.query(
        `INSERT INTO document_readings (application_id, document_id, document_version, position, status, detected_type, matches_category, summary, fields, issues, skip_reason, model, input_tokens, output_tokens, read_at, numbers_enc)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (document_id) DO UPDATE SET position = EXCLUDED.position, status = EXCLUDED.status, detected_type = EXCLUDED.detected_type,
           matches_category = EXCLUDED.matches_category, summary = EXCLUDED.summary, fields = EXCLUDED.fields, issues = EXCLUDED.issues,
           skip_reason = EXCLUDED.skip_reason, model = EXCLUDED.model, input_tokens = EXCLUDED.input_tokens, output_tokens = EXCLUDED.output_tokens,
           read_at = EXCLUDED.read_at, numbers_enc = EXCLUDED.numbers_enc, attempts = document_readings.attempts + 1`,
        [
          appId, d.id, d.version_no, position, r.status,
          r.reading?.detected_type ?? null, r.reading?.matches_category ?? null, r.reading?.summary ?? null,
          JSON.stringify(r.reading?.fields ?? []), JSON.stringify(r.reading?.issues ?? []), r.skipReason ?? null,
          r.model ?? null, r.inputTokens ?? null, r.outputTokens ?? null, ctx.now,
          r.numbers?.length ? encryptField(JSON.stringify(r.numbers)) : null,
        ],
      );

    if (!(READABLE_TYPES as readonly string[]).includes(d.mime_type)) {
      await save({ status: "SKIPPED", skipReason: "This file type is not read automatically (PDF and images only). Open it to check it." });
      skipped++;
      continue;
    }
    if (Number(d.size_bytes) > MAX_READ_BYTES) {
      await save({ status: "SKIPPED", skipReason: "This file is too large to read automatically. Open it to check it." });
      skipped++;
      continue;
    }
    try {
      const data = await objectStore().get(d.storage_key);
      const res = await model.read({
        filename: d.filename,
        mimeType: d.mime_type,
        data,
        categoryLabel: CATEGORY_LABEL[d.category] ?? d.category,
        position,
        total: docs.length,
        facility: facts,
      });
      const reading = maskReading(res.output);
      const numbers = numberedFields(res.output);
      if (!reading.readable) await save({ status: "SKIPPED", reading, skipReason: "The file could not be read (blank, damaged or too unclear).", model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens });
      else await save({ status: "READ", reading, numbers, model: res.model, inputTokens: res.inputTokens, outputTokens: res.outputTokens });
      if (reading.readable) read++;
      else skipped++;
    } catch (e) {
      // Rate limits, overload and network faults: stop here and let the job retry with backoff.
      if (isTransientModelError(e)) throw e;
      await save({ status: "FAILED", skipReason: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
      failed++;
    }
  }

  const remaining = todo.length - Math.min(todo.length, limit);
  let reviewed = false;
  if (remaining === 0) reviewed = await reviewIfChanged(ctx, appId, docs);

  if (read + skipped + failed > 0 || reviewed) {
    await auditOutsideTx(ctx, { action: "DOCUMENTS_READ_BY_AI", applicationId: appId, details: { read, skipped, failed, remaining, reviewed } });
  }
  return { read, skipped, failed, remaining, reviewed };
}

/** The cross-document check, run when there are readings newer than the last check. */
async function reviewIfChanged(ctx: Ctx, appId: string, docs: DocumentRow[]): Promise<boolean> {
  const current = new Set(docs.map((d) => d.id));
  const readings = (await readingsFor(db, appId)).filter((r) => r.status === "READ" && current.has(r.document_id));
  if (!readings.length) return false;
  const last = (await db.query<{ created_at: Date; documents_read: number }>("SELECT created_at, documents_read FROM facility_document_reviews WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1", [appId])).rows[0];
  const newest = Math.max(...readings.map((r) => new Date(r.read_at).getTime()));
  if (last && last.created_at.getTime() >= newest && last.documents_read === readings.length) return false;

  const byId = new Map(docs.map((d) => [d.id, d]));
  const text = readings
    .map((r) => {
      const d = byId.get(r.document_id)!;
      const fields = r.fields.map((f) => `  - ${f.name}: ${f.value}`).join("\n");
      return `${r.position}. "${d.filename}" (uploaded as ${CATEGORY_LABEL[d.category] ?? d.category}; appears to be ${r.detected_type})\n  ${r.summary}\n${fields}`;
    })
    .join("\n\n");
  const res = await documentReaderModel().review({ facility: await facilityFacts(db, appId), readings: text });
  const out = res.output;
  await db.query(
    "INSERT INTO facility_document_reviews (application_id, documents_read, summary, findings, model, input_tokens, output_tokens, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [
      appId,
      readings.length,
      maskLongNumbers(out.summary).slice(0, 2000),
      JSON.stringify(out.findings.slice(0, 20).map((f) => ({ severity: f.severity, text: maskLongNumbers(f.text).slice(0, 500), documents: f.documents.slice(0, 10).map((x) => maskLongNumbers(x).slice(0, 150)) }))),
      res.model,
      res.inputTokens,
      res.outputTokens,
      ctx.now,
    ],
  );
  return true;
}

/** Idempotency key for the next reading job: changes whenever the next document to read (or its attempt) changes. */
async function nextReadingKey(q: Db, appId: string): Promise<string | null> {
  const docs = await documentsInReadingOrder(q, appId);
  const existing = new Map((await readingsFor(q, appId)).map((r) => [r.document_id, r]));
  const next = docs.find((d) => needsReading(d, existing.get(d.id)));
  if (!next) return null;
  return `READ_DOCUMENTS:${appId}:${next.id}:${existing.get(next.id)?.attempts ?? 0}`;
}

/**
 * Worker sweep: queue a reading job for every open facility with a document not yet read. Does nothing while
 * the switch is off or no key is configured.
 */
export async function queueDocumentReading(now: Date, enqueue: (j: { kind: string; applicationId: string; key: string; runAt: Date }) => Promise<unknown>, limit = 50) {
  const avail = await readerAvailable();
  if (!avail.on || !avail.configured) return 0;
  const apps = (
    await db.query<{ application_id: string }>(
      `SELECT DISTINCT d.application_id FROM documents d JOIN applications a ON a.id = d.application_id
        LEFT JOIN document_readings r ON r.document_id = d.id
        WHERE d.superseded_at IS NULL AND d.scan_status = 'CLEAN' AND d.purged_at IS NULL AND a.stage <> ALL($1::text[])
          AND (r.id IS NULL OR (r.status = 'FAILED' AND r.attempts < $2))
        LIMIT $3`,
      [TERMINAL_STAGES as readonly string[], MAX_READ_ATTEMPTS, limit],
    )
  ).rows;
  let queued = 0;
  for (const a of apps) {
    const key = await nextReadingKey(db, a.application_id);
    if (key) {
      await enqueue({ kind: "READ_DOCUMENTS", applicationId: a.application_id, key, runAt: now });
      queued++;
    }
  }
  return queued;
}

/** An officer asks for the documents to be read now (also re-reads ones that failed three times). */
export async function requestDocumentReading(ctx: Ctx, appId: string, enqueue: (j: { kind: string; applicationId: string; key: string; runAt: Date }) => Promise<unknown>) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  if (!(await caseAccess(db, actor.staffId, appId)).canView) throw forbidden();
  const avail = await readerAvailable();
  if (!avail.on) throw gate("The ARAF document reader is switched off. A Super Admin can switch it on in Feature controls.");
  if (!avail.configured) throw gate("The ARAF document reader has no AI provider key on the server yet.");
  await withTx(async (tx) => {
    await tx.query("UPDATE document_readings SET attempts = 0 WHERE application_id = $1 AND status = 'FAILED'", [appId]);
    await audit(tx, ctx, { action: "DOCUMENT_READING_REQUESTED", applicationId: appId });
  });
  await enqueue({ kind: "READ_DOCUMENTS", applicationId: appId, key: `READ_DOCUMENTS:${appId}:manual:${ctx.now.getTime()}`, runAt: ctx.now });
}

/**
 * The full account numbers, BVNs and other long numbers read from one document, for an officer on the facility
 * to check (for example against the disbursement account). Every reveal, and every refused attempt, is audited.
 */
export async function revealReadingNumbers(ctx: Ctx, readingId: string) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  const r = (await db.query<{ application_id: string; document_id: string; numbers_enc: string | null }>("SELECT application_id, document_id, numbers_enc FROM document_readings WHERE id = $1", [readingId])).rows[0];
  if (!r) throw notFound();
  if (!(await caseAccess(db, actor.staffId, r.application_id)).canView) {
    await auditOutsideTx(ctx, { action: "SENSITIVE_REVEAL", outcome: "DENIED", applicationId: r.application_id, documentId: r.document_id, details: { fields: ["documentReading.numbers"] } });
    throw forbidden();
  }
  const numbers = r.numbers_enc ? (JSON.parse(decryptField(r.numbers_enc)) as { name: string; value: string }[]) : [];
  await auditOutsideTx(ctx, { action: "SENSITIVE_REVEAL", applicationId: r.application_id, documentId: r.document_id, details: { fields: ["documentReading.numbers"], count: numbers.length } });
  return numbers;
}

/** What the Documents tab shows. */
export async function documentReadingView(q: Db, appId: string) {
  const avail = await readerAvailable(q);
  const docs = await documentsInReadingOrder(q, appId);
  const current = new Set(docs.map((d) => d.id));
  const readings = (await readingsFor(q, appId)).filter((r) => current.has(r.document_id));
  const review = (await q.query<FacilityReview>("SELECT documents_read, summary, findings, created_at FROM facility_document_reviews WHERE application_id = $1 ORDER BY created_at DESC LIMIT 1", [appId])).rows[0] ?? null;
  return {
    ...avail,
    total: docs.length,
    read: readings.filter((r) => r.status === "READ").length,
    pending: docs.filter((d) => needsReading(d, readings.find((r) => r.document_id === d.id))).length,
    // The encrypted numbers never leave the server; the screen only learns whether there are any to reveal.
    byDocument: Object.fromEntries(readings.map(({ numbers_enc, ...r }) => [r.document_id, { ...r, numbers_enc: null, has_numbers: !!numbers_enc }])) as Record<string, DocumentReadingRow & { has_numbers: boolean }>,
    review,
  };
}
export type DocumentReadingView = Awaited<ReturnType<typeof documentReadingView>>;
