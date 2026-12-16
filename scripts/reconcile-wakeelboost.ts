/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Bidirectional reconciliation of WakeelBoost cases between the ARAF production database and the
 * WakeelBoost production database.
 *
 * - Copies WakeelBoost-only cases into ARAF (delegated to scripts/migrate-wakeelboost.ts --incremental).
 * - Copies ARAF-only WakeelBoost cases into WakeelBoost, re-keying encrypted identifiers, customer
 *   identity hashes, staff references and copying document objects between S3 buckets.
 * - For cases present in both databases, the newer side (updated_at) is copied over the stale side.
 *   Missing documents/decisions/versions are added; files are copied between buckets.
 *
 * Default is a dry run (all database writes are rolled back and no objects are copied).
 * Pass --apply to commit. Pass --skip-docs to skip S3 object copies.
 *
 * Env: ARAF .env, WB .env.wakeelboost-prod (override with ARAF_ENV_FILE / WB_ENV_FILE).
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

type Row = Record<string, any>;
type Env = Record<string, string>;
const APPLY = process.argv.includes("--apply");
const SKIP_DOCS = process.argv.includes("--skip-docs");
const NEW_ONLY = process.argv.includes("--new-only");
const LIMIT = Number((process.argv.find((x) => x.startsWith("--limit=")) ?? "--limit=0").split("=")[1] || 0);
const ARAF_ENV = process.env.ARAF_ENV_FILE ?? ".env";
const WB_ENV = process.env.WB_ENV_FILE ?? ".env.wakeelboost-prod";
const BATCH = 400;

function loadEnv(file: string): Env {
  const p = path.resolve(process.cwd(), file);
  if (!existsSync(p)) throw new Error(`Missing env file ${file}`);
  const out: Env = {};
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
function pgClient(raw: string): Client {
  const u = new URL(raw);
  u.search = "";
  return new Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
}
function key32(value: string, name: string): Buffer {
  const b = Buffer.from(value, "base64");
  if (b.length !== 32) throw new Error(`${name} must decode to 32 bytes (got ${b.length})`);
  return b;
}
const aEnv = loadEnv(ARAF_ENV);
const wEnv = loadEnv(WB_ENV);
const aDb = pgClient(aEnv.DATABASE_URL);
const wDb = pgClient(wEnv.DATABASE_URL);

const aFieldKey = key32(aEnv.FIELD_ENCRYPTION_KEY, "ARAF FIELD_ENCRYPTION_KEY");
const wFieldKey = key32(wEnv.FIELD_ENCRYPTION_KEY, "WB FIELD_ENCRYPTION_KEY");
const wPrevFieldKeys = (wEnv.FIELD_ENCRYPTION_KEYS_PREVIOUS ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => key32(x, "WB previous field key"));
const aHmacKey = key32(aEnv.APP_HMAC_KEY, "ARAF APP_HMAC_KEY");
const wHmacKey = key32(wEnv.APP_HMAC_KEY, "WB APP_HMAC_KEY");

function decryptField(enc: string, keys: Buffer[]): string {
  const [v, iv, tag, ct] = enc.split(":");
  if (v !== "v1") throw new Error(`Unknown field encryption version ${v}`);
  let last: unknown;
  for (const key of keys) {
    try {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
    } catch (e) { last = e; }
  }
  throw last instanceof Error ? last : new Error("decryption failed");
}
function encryptField(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}
const hmacWith = (key: Buffer, value: string) => createHmac("sha256", key).update(value).digest("hex");
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const assetCost = (items: Row[] | null | undefined) => (items ?? []).reduce((s, i) => s + Number(i.quantity ?? 0) * Number(i.unitCostKobo ?? 0), 0);
function materialJson(type: string, data: Row, bvn: string | null, tin: string | null, directors: { fullName: string; bvn: string }[]): string {
  return JSON.stringify({
    type,
    customerName: data.customerName ?? "",
    businessName: data.businessName ?? "",
    companyName: data.companyName ?? "",
    registrationNumber: data.registrationNumber ?? "",
    amount: data.requestedAmountKobo ?? null,
    tenor: data.tenorMonths ?? null,
    items: Array.isArray(data.items) ? data.items : [],
    assetCost: assetCost(data.items),
    supplier: data.supplierName ?? "",
    invoiceRef: data.invoiceRef ?? "",
    bvn,
    tin,
    directors: directors.map((x) => [x.fullName, x.bvn]),
  });
}
const wbDigest = (type: string, data: Row, bvn: string | null, tin: string | null, dirs: { fullName: string; bvn: string }[]) =>
  "h1:" + hmacWith(wHmacKey, "material:" + materialJson(type, data, bvn, tin, dirs));
const aDigest = (type: string, data: Row, bvn: string | null, tin: string | null, dirs: { fullName: string; bvn: string }[]) =>
  sha256(materialJson(type, data, bvn, tin, dirs));

function quoteIdent(name: string) { return `"${name.replace(/"/g, '""')}"`; }

class Target {
  readonly cols = new Map<string, Set<string>>();
  readonly jsonCols = new Map<string, Set<string>>();
  constructor(readonly db: Client) {}
  async columns(table: string): Promise<Set<string>> {
    let c = this.cols.get(table);
    if (!c) {
      const r = await this.db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1", [table]);
      c = new Set(r.rows.map((x) => x.column_name as string));
      this.cols.set(table, c);
    }
    return c;
  }
  async json(table: string): Promise<Set<string>> {
    let c = this.jsonCols.get(table);
    if (!c) {
      const r = await this.db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND data_type IN ('json','jsonb')", [table]);
      c = new Set(r.rows.map((x) => x.column_name as string));
      this.jsonCols.set(table, c);
    }
    return c;
  }
  async insert(table: string, rows: Row[]): Promise<number> {
    if (!rows.length) return 0;
    const cols = await this.columns(table);
    const json = await this.json(table);
    const keys = Object.keys(rows[0]).filter((k) => cols.has(k) && rows[0][k] !== undefined);
    if (!keys.length) return 0;
    let n = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((r) => `(${keys.map((k) => { const v = r[k] ?? null; params.push(v !== null && json.has(k) ? JSON.stringify(v) : v); return "$" + params.length; }).join(",")})`);
      const res = await this.db.query(`INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(",")}) VALUES ${tuples.join(",")} ON CONFLICT DO NOTHING`, params);
      n += res.rowCount ?? 0;
    }
    return n;
  }
  async upsert(table: string, rows: Row[], key = "id"): Promise<number> {
    if (!rows.length) return 0;
    const cols = await this.columns(table);
    const json = await this.json(table);
    const keys = Object.keys(rows[0]).filter((k) => cols.has(k) && rows[0][k] !== undefined);
    if (!keys.length) return 0;
    const updateCols = keys.filter((k) => k !== key && k !== "seq");
    let n = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((r) => `(${keys.map((k) => { const v = r[k] ?? null; params.push(v !== null && json.has(k) ? JSON.stringify(v) : v); return "$" + params.length; }).join(",")})`);
      const conflict = updateCols.length ? `DO UPDATE SET ${updateCols.map((k) => `${quoteIdent(k)} = EXCLUDED.${quoteIdent(k)}`).join(", ")}` : "DO NOTHING";
      const res = await this.db.query(`INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(",")}) VALUES ${tuples.join(",")} ON CONFLICT (${quoteIdent(key)}) ${conflict}`, params);
      n += res.rowCount ?? 0;
    }
    return n;
  }
  async updateByValues(table: string, column: string, values: { id: string; value: string }[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < values.length; i += BATCH) {
      const chunk = values.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((v) => { params.push(v.id, v.value); return `($${params.length - 1}::uuid, $${params.length}::uuid)`; });
      const res = await this.db.query(`UPDATE ${quoteIdent(table)} t SET ${quoteIdent(column)} = v.value FROM (VALUES ${tuples.join(",")}) AS v(id, value) WHERE t.id = v.id`, params);
      n += res.rowCount ?? 0;
    }
    return n;
  }
}
const aTarget = new Target(aDb);
const wTarget = new Target(wDb);

function s3(env: Env): S3Client {
  return new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? "true") !== "false",
    credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
  });
}
async function s3Retry<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 5; i++) {
    try { return await fn(); } catch (e) {
      const st = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (st === 404 || st === 403) throw e;
      last = e;
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}
interface DocCopy { id: string; key: string; size: number; sha: string; from: "a" | "w"; }
const docCopies: DocCopy[] = [];

async function copyObjects() {
  if (!docCopies.length) return { copied: 0, skipped: 0, failed: 0 };
  const aS3 = s3(aEnv), wS3 = s3(wEnv);
  let copied = 0, skipped = 0, failed = 0;
  const seen = new Set<string>();
  for (const d of docCopies) {
    const tag = `${d.from}:${d.key}`;
    if (seen.has(tag)) continue;
    seen.add(tag);
    const [src, srcEnv, dst, dstEnv] = d.from === "a" ? [aS3, aEnv, wS3, wEnv] : [wS3, wEnv, aS3, aEnv];
    try {
      try {
        const h = await s3Retry(() => dst.send(new HeadObjectCommand({ Bucket: dstEnv.S3_BUCKET, Key: d.key })));
        if (Number(h.ContentLength ?? -1) === Number(d.size)) { skipped++; continue; }
      } catch (e) {
        const st = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
        if (st !== 404 && st !== 403) throw e;
      }
      const obj = await s3Retry(() => src.send(new GetObjectCommand({ Bucket: srcEnv.S3_BUCKET, Key: d.key })));
      const body = Buffer.from(await obj.Body!.transformToByteArray());
      if (d.size && body.length !== Number(d.size)) throw new Error(`size differs (${body.length} vs ${d.size})`);
      const digest = sha256(body);
      await s3Retry(() => dst.send(new PutObjectCommand({ Bucket: dstEnv.S3_BUCKET, Key: d.key, Body: body, ContentType: "application/octet-stream", Metadata: { sha256: digest } })));
      copied++;
    } catch (e) {
      failed++;
      console.error(`  object copy failed ${tag}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { copied, skipped, failed };
}

// ---------------------------------------------------------------- staff & roles
const aStaffAll = new Map<string, { id: string; email: string }>();
const wStaffAll = new Map<string, { id: string; email: string }>();
const wStaffByEmail = new Map<string, string>();
const aStaffByEmail = new Map<string, string>();
const maps: { a2w: Map<string, string>; w2a: Map<string, string> } = { a2w: new Map(), w2a: new Map() };

async function loadStaff() {
  for (const r of (await aDb.query("SELECT id, email FROM staff")).rows) { aStaffAll.set(r.id, r); aStaffByEmail.set(r.email, r.id); }
  for (const r of (await wDb.query("SELECT id, email FROM staff")).rows) { wStaffAll.set(r.id, r); wStaffByEmail.set(r.email, r.id); }
}
/** Ensure every referenced source staff member exists in the target; returns source->target map. */
async function ensureStaff(src: "a" | "w", ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const srcDb = src === "a" ? aDb : wDb;
  const srcAll = src === "a" ? aStaffAll : wStaffAll;
  const dstAll = src === "a" ? wStaffAll : aStaffAll;
  const dstByEmail = src === "a" ? wStaffByEmail : aStaffByEmail;
  const dstDb = src === "a" ? wDb : aDb;
  const srcByEmail = src === "a" ? aStaffByEmail : wStaffByEmail;
  const map = new Map<string, string>();
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  const missing: string[] = [];
  for (const id of wanted) {
    const s = srcAll.get(id) ?? (await srcDb.query("SELECT id, email FROM staff WHERE id=$1", [id])).rows[0];
    if (!s) throw new Error(`Staff ${id} missing in source ${src}`);
    const found = dstByEmail.get(s.email);
    if (found) map.set(id, found);
    else missing.push(id);
  }
  if (missing.length) {
    const rows = (await srcDb.query("SELECT * FROM staff WHERE id = ANY($1::uuid[])", [missing])).rows;
    const created: Row[] = [];
    for (const r of rows) {
      let newId = src === "a" ? randomUUID() : (dstAll.has(r.id) ? randomUUID() : r.id);
      const targetId = src === "a" ? newId : (dstAll.has(r.id) ? newId : r.id);
      map.set(r.id, targetId);
      created.push({ ...r, id: targetId });
      if (src === "a") wStaffAll.set(targetId, { id: targetId, email: r.email }); else aStaffAll.set(targetId, { id: targetId, email: r.email });
      dstByEmail.set(r.email, targetId);
      srcByEmail.set(r.email, r.id);
    }
    const dstT = src === "a" ? wTarget : aTarget;
    await dstT.insert("staff", created);
  }
  // Ensure active role assignments exist in target for referenced staff.
  const dstT = src === "a" ? wTarget : aTarget;
  const roleRows = (await srcDb.query("SELECT * FROM role_assignments WHERE staff_id = ANY($1::uuid[]) AND active", [wanted])).rows;
  const roleInserts: Row[] = [];
  const dstTag = src === "a" ? "w" : "a";
  const roleCache: Set<string> | undefined = (globalThis as any).__roleCache?.get(dstTag);
  for (const r of roleRows) {
    const dstStaff = map.get(r.staff_id);
    if (!dstStaff) continue;
    const key = dstStaff + ":" + r.role;
    const exists = roleCache ? roleCache.has(key) : (await dstDb.query("SELECT 1 FROM role_assignments WHERE staff_id=$1 AND role=$2 AND active", [dstStaff, r.role])).rowCount;
    if (!exists) { roleInserts.push({ id: randomUUID(), staff_id: dstStaff, role: r.role, region: r.region ?? null, business_unit: r.business_unit ?? null, active: true, granted_by: r.granted_by ? map.get(r.granted_by) ?? null : null, granted_at: r.granted_at, revoked_by: null, revoked_at: null }); roleCache?.add(key); }
  }
  if (roleInserts.length) await dstT.insert("role_assignments", roleInserts);
  return map;
}

// ---------------------------------------------------------------- versions/customers
async function identityForApp(src: "a" | "w", app: Row): Promise<{ type: string; identity: string | null } | null> {
  if (!app.customer_id) return null;
  const db = src === "a" ? aDb : wDb;
  const keys = src === "a" ? [aFieldKey] : [wFieldKey, ...wPrevFieldKeys];
  const v = (await db.query("SELECT * FROM application_versions WHERE application_id=$1 ORDER BY version_no DESC LIMIT 1", [app.id])).rows[0];
  let identity: string | null = null;
  if (app.applicant_type === "LIMITED") {
    const reg = String(v?.data?.registrationNumber ?? "").trim().toUpperCase();
    identity = reg ? `RC:${reg}` : null;
  } else if (v?.bvn_enc) {
    identity = `BVN:${decryptField(v.bvn_enc, keys)}`;
  }
  return { type: app.applicant_type, identity };
}

async function copyCustomerToW(apps: Row[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = [...new Set(apps.map((a) => a.customer_id).filter(Boolean))];
  if (!ids.length) return map;
  const customers = (await aDb.query("SELECT * FROM customers WHERE id = ANY($1::uuid[])", [ids])).rows;
  const byHash = new Map((await wDb.query("SELECT id, identity_hash FROM customers WHERE identity_hash IS NOT NULL")).rows.map((c) => [c.identity_hash as string, c.id as string]));
  const existingById = new Set((await wDb.query("SELECT id FROM customers WHERE id = ANY($1::uuid[])", [ids])).rows.map((c) => c.id as string));
  const toInsert: Row[] = [];
  for (const c of customers) {
    const app = apps.find((x) => x.customer_id === c.id);
    const ident = app ? await identityForApp("a", app) : null;
    const hash = ident?.identity ? hmacWith(wHmacKey, ident.identity) : null;
    const hit = hash ? byHash.get(hash) : null;
    if (hit) { map.set(c.id, hit); continue; }
    const newId = existingById.has(c.id) ? randomUUID() : c.id;
    map.set(c.id, newId);
    if (hash) byHash.set(hash, newId);
    toInsert.push({ ...c, id: newId, identity_hash: hash });
  }
  if (toInsert.length) await wTarget.insert("customers", toInsert);
  return map;
}

/** Re-encrypt version/director identifiers and recompute material digest for the opposite database. */
function convertVersion(v: Row, directors: Row[], src: "a" | "w", applicantType: string, staffMap: Map<string, string>): { version: Row; dirs: Row[] } {
  const srcKeys = src === "a" ? [aFieldKey] : [wFieldKey, ...wPrevFieldKeys];
  const dstKey = src === "a" ? wFieldKey : aFieldKey;
  const bvn = v.bvn_enc ? decryptField(v.bvn_enc, srcKeys) : null;
  const tin = v.tin_enc ? decryptField(v.tin_enc, srcKeys) : null;
  const nin = src === "w" && v.nin_enc ? decryptField(v.nin_enc, srcKeys) : null;
  const dirsPlain = directors.map((d) => ({
    fullName: d.full_name,
    bvn: d.bvn_enc ? decryptField(d.bvn_enc, srcKeys) : "",
    nin: src === "w" && d.nin_enc ? decryptField(d.nin_enc, srcKeys) : null,
  }));
  const digest = v.material_digest
    ? (src === "a"
        ? wbDigest(applicantType, v.data, bvn, tin, dirsPlain.map((d) => ({ fullName: d.fullName, bvn: d.bvn })))
        : aDigest(applicantType, v.data, bvn, tin, dirsPlain.map((d) => ({ fullName: d.fullName, bvn: d.bvn }))))
    : null;
  const version: Row = {
    ...v,
    bvn_enc: bvn ? encryptField(bvn, dstKey) : null,
    tin_enc: tin ? encryptField(tin, dstKey) : null,
    nin_enc: nin ? encryptField(nin, dstKey) : null,
    nin_last4: nin ? nin.slice(-4) : (src === "a" ? null : v.nin_last4 ?? null),
    created_by: staffMap.get(v.created_by) ?? v.created_by,
    material_digest: digest,
  };
  const dirs = directors.map((d, i) => ({
    ...d,
    bvn_enc: encryptField(dirsPlain[i].bvn, dstKey),
    bvn_last4: dirsPlain[i].bvn ? dirsPlain[i].bvn.slice(-4) : d.bvn_last4,
    nin_enc: dirsPlain[i].nin ? encryptField(dirsPlain[i].nin!, dstKey) : null,
    nin_last4: dirsPlain[i].nin ? dirsPlain[i].nin!.slice(-4) : (src === "a" ? null : d.nin_last4 ?? null),
  }));
  return { version, dirs };
}

function decisionKind(d: Row): string {
  if (d.action === "REJECT") return "DECLINE";
  if (["RETURN", "REQUEST_INITIATOR", "SEND_FOR_CORRECTION"].includes(d.action)) return "CORRECTION";
  if (d.stage === "BUSINESS_ENDORSEMENT") return "BUSINESS_REVIEW";
  if (["FIRST_CREDIT_REVIEW", "SECOND_CREDIT_REVIEW", "UNIT_HEAD_REVIEW", "DIVISIONAL_HEAD_REVIEW", "CREDIT_CORRECTION"].includes(d.stage)) return "CREDIT";
  if (["INITIATOR_CORRECTION", "OFFER_PREPARATION", "VENDOR_CONFIRMATION"].includes(d.stage)) return "INITIATOR";
  return "OPERATIONAL";
}

async function targetOfferTemplate(src: "a" | "w", applicantType: string, templateId: string | null): Promise<string | null> {
  if (!templateId) return null;
  const srcDb = src === "a" ? aDb : wDb;
  const t = (await srcDb.query("SELECT applicant_type, doc_type FROM offer_templates WHERE id=$1", [templateId]).catch(() => ({ rows: [] }))).rows[0];
  if (!t) {
    const dstDb = src === "a" ? wDb : aDb;
    const h = (await dstDb.query("SELECT id FROM offer_templates WHERE status='ACTIVE' AND coalesce(applicant_type,$2)=$2 LIMIT 1", [null, applicantType]).catch(() => ({ rows: [] }))).rows[0];
    return h?.id ?? null;
  }
  const dstDb = src === "a" ? wDb : aDb;
  const docType = t.doc_type ?? "OFFER_LETTER";
  const row = (await dstDb.query("SELECT id FROM offer_templates WHERE status='ACTIVE' AND coalesce(applicant_type,$2)=$2 AND coalesce(doc_type,$3)=$3 LIMIT 1", [null, t.applicant_type ?? applicantType, docType]).catch(() => ({ rows: [] }))).rows[0];
  return row?.id ?? null;
}

/** Copy one application aggregate from source DB into target DB (new rows; existing rows for shared apps are upserted). */
async function syncApp(src: "a" | "w", appId: string, opts: { isNew: boolean }): Promise<{ inserted: Record<string, number> }> {
  const srcDb = src === "a" ? aDb : wDb;
  const dstDb = src === "a" ? wDb : aDb;
  const dstT = src === "a" ? wTarget : aTarget;
  const inserted: Record<string, number> = {};
  const bump = (k: string, n: number) => { if (n) inserted[k] = (inserted[k] ?? 0) + n; };

  const app = (await srcDb.query("SELECT * FROM applications WHERE id=$1", [appId])).rows[0];
  if (!app) throw new Error(`Application ${appId} missing in source ${src}`);
  const versions = (await srcDb.query("SELECT * FROM application_versions WHERE application_id=$1 ORDER BY version_no", [appId])).rows;
  const versionIds = versions.map((v) => v.id);
  const directors = versionIds.length ? (await srcDb.query("SELECT * FROM application_directors WHERE version_id = ANY($1::uuid[]) ORDER BY version_id, position", [versionIds])).rows : [];
  const tasks = (await srcDb.query("SELECT * FROM tasks WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const decisions = (await srcDb.query("SELECT * FROM decisions WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const corrections = (await srcDb.query("SELECT * FROM corrections WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const assessments = (await srcDb.query("SELECT * FROM credit_assessments WHERE application_id=$1 ORDER BY created_at", [appId])).rows;
  const reminders = (await srcDb.query("SELECT * FROM reminders WHERE application_id=$1 ORDER BY sent_at", [appId])).rows;
  const documents = (await srcDb.query("SELECT * FROM documents WHERE application_id=$1 ORDER BY uploaded_at", [appId])).rows;
  const disbursements = (await srcDb.query("SELECT * FROM disbursements WHERE application_id=$1", [appId])).rows;
  const instalments = (await srcDb.query("SELECT * FROM repayment_instalments WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const closures = (await srcDb.query("SELECT * FROM closure_events WHERE application_id=$1", [appId])).rows;
  const assignmentChanges = (await srcDb.query("SELECT ac.* FROM assignment_changes ac JOIN tasks t ON t.id=ac.task_id WHERE t.application_id=$1", [appId]).catch(() => ({ rows: [] }))).rows;

  const staffIds: (string | null | undefined)[] = [
    app.initiator_id, app.selected_rbe_id, app.endorser_id, app.first_reviewer_id, app.second_reviewer_id, app.pack_co3_id, app.do1_id, app.do2_id,
    app.vendor_confirmed_by, app.process_completed_by, app.product_manager_id, app.assigned_rm_id, app.oss_reviewer_id, app.team_lead_id, app.hrs_id, app.hou_id,
    app.mo_head_id, app.cx_reviewer_id, app.pdo_id, app.routing_unit_head_id,
    ...tasks.flatMap((t) => [t.assignee_id, t.completed_by]),
    ...decisions.map((d) => d.actor_id),
    ...corrections.flatMap((c) => [c.from_assignee_id, c.requested_by]),
    ...assessments.map((a) => a.assessor_id),
    ...reminders.map((r) => r.sent_by),
    ...documents.map((d) => d.uploaded_by),
    ...disbursements.map((d) => d.recorded_by),
    ...closures.map((c) => c.completed_by),
    ...assignmentChanges.flatMap((c) => [c.from_staff_id, c.to_staff_id, c.changed_by]),
  ];
  const map = await ensureStaff(src, staffIds);
  const m = (id: string | null | undefined) => (id ? map.get(id) ?? id : null);
  let customerId = app.customer_id ?? null;
  if (src === "a" && opts.isNew) {
    const cmap = await copyCustomerToW([app]);
    customerId = app.customer_id ? cmap.get(app.customer_id) ?? null : null;
  }
  const templateId = await targetOfferTemplate(src, app.applicant_type, app.offer_template_id);

  // Application row.
  const appRow: Row = {
    ...app,
    ...(src === "a" && opts.isNew ? { ref: (globalThis as any).__aToWRef?.get(appId) ?? app.ref } : {}),
    initiator_id: m(app.initiator_id)!,
    customer_id: customerId,
    selected_rbe_id: m(app.selected_rbe_id),
    endorser_id: m(app.endorser_id),
    first_reviewer_id: m(app.first_reviewer_id),
    second_reviewer_id: m(app.second_reviewer_id),
    pack_co3_id: m(app.pack_co3_id),
    do1_id: m(app.do1_id),
    do2_id: m(app.do2_id),
    vendor_confirmed_by: m(app.vendor_confirmed_by),
    process_completed_by: m(app.process_completed_by),
    product_manager_id: m(app.product_manager_id),
    assigned_rm_id: m(app.assigned_rm_id),
    oss_reviewer_id: m(app.oss_reviewer_id),
    team_lead_id: m(app.team_lead_id),
    hrs_id: m(app.hrs_id),
    hou_id: m(app.hou_id),
    mo_head_id: m(app.mo_head_id),
    cx_reviewer_id: m(app.cx_reviewer_id),
    pdo_id: m(app.pdo_id),
    routing_unit_head_id: m(app.routing_unit_head_id),
    offer_template_id: templateId ?? app.offer_template_id ?? null,
    current_version_id: null,
    active_correction_id: null,
  };
  if (opts.isNew) {
    delete appRow.workflow;
    bump("applications", await dstT.insert("applications", [appRow]));
  } else {
    // Only update columns that exist in the target; preserve target-only product/workflow columns and identity.
    const cols = await dstT.columns("applications");
    const keys = ["stage", "status", "route", "requested_amount_kobo", "customer_name", "selected_rbe_id", "endorser_id", "first_reviewer_id", "second_reviewer_id", "pack_co3_id", "do1_id", "do2_id", "offer_template_id", "lock_version", "updated_at", "disbursed_at", "process_completed_at", "process_completed_by", "vendor_confirmed_at", "vendor_confirmed_by", "repayment_prompts_active_at", "closed_at", "rejected_at", "retention_until", "region", "business_unit", "product_manager_id", "credit_check_status", "credit_check_note", "credit_check_id", "rm_proceeded_at", "rm_proceeded_by", "rm_proceed_reason", "pm_hold_submitted_at", "pii_purged_at"];
    const sets: string[] = []; const params: unknown[] = [appId];
    for (const k of keys) {
      if (!cols.has(k) || appRow[k] === undefined) continue;
      const json = (await dstT.json("applications")).has(k);
      params.push(appRow[k] === null ? null : json ? JSON.stringify(appRow[k]) : appRow[k]);
      sets.push(`${quoteIdent(k)} = $${params.length}`);
    }
    if (sets.length) await dstDb.query(`UPDATE applications SET ${sets.join(", ")} WHERE id = $1`, params);
  }

  // Versions and directors.
  const existingVersions = new Set((await dstDb.query("SELECT id FROM application_versions WHERE application_id=$1", [appId])).rows.map((r) => r.id as string));
  const newVersions: Row[] = [], newDirs: Row[] = [];
  for (const v of versions) {
    if (existingVersions.has(v.id)) continue;
    const dirs = directors.filter((d) => d.version_id === v.id);
    const c = convertVersion(v, dirs, src, app.applicant_type, map);
    newVersions.push(c.version);
    newDirs.push(...c.dirs);
  }
  if (newVersions.length) bump("application_versions", await dstT.insert("application_versions", newVersions));
  if (newDirs.length) bump("application_directors", await dstT.insert("application_directors", newDirs));

  // Tasks: upsert source tasks and cancel target-only open tasks.
  const srcTaskIds = new Set(tasks.map((t) => t.id));
  const dstOpenTasks = (await dstDb.query("SELECT id FROM tasks WHERE application_id=$1 AND status='OPEN'", [appId])).rows;
  for (const t of dstOpenTasks) if (!srcTaskIds.has(t.id)) await dstDb.query("UPDATE tasks SET status='CANCELLED', completed_at=$2, outcome='SUPERSEDED' WHERE id=$1", [t.id, app.updated_at]);
  const taskRows = tasks.map((t) => ({ ...t, seq: undefined, assignee_id: m(t.assignee_id), completed_by: m(t.completed_by), version_id: t.version_id ?? null }));
  bump("tasks", await dstT.upsert("tasks", taskRows));

  // Decisions (immutable; insert missing only). ARAF's decisions table needs decision_kind.
  const decRows = decisions.map((d) => ({
    ...d,
    seq: undefined,
    actor_id: m(d.actor_id)!,
    version_id: d.version_id ?? null,
    assessment_id: d.assessment_id ?? null,
    ...(src === "w" ? { decision_kind: decisionKind(d) } : {}),
  }));
  bump("decisions", await dstT.insert("decisions", decRows));

  // Corrections.
  const corrRows = corrections.map((c) => ({ ...c, seq: undefined, parent_id: null, from_assignee_id: m(c.from_assignee_id), requested_by: m(c.requested_by)!, recipient_id: src === "a" ? undefined : null }));
  bump("corrections", await dstT.upsert("corrections", corrRows));
  const corrParents = corrections.filter((c) => c.parent_id).map((c) => ({ id: c.id, value: c.parent_id }));
  if (corrParents.length) await dstT.updateByValues("corrections", "parent_id", corrParents);

  // Assessments, reminders, assignment changes.
  bump("credit_assessments", await dstT.upsert("credit_assessments", assessments.map((a) => ({ ...a, assessor_id: m(a.assessor_id)!, pricing_settings_id: null }))));
  bump("reminders", await dstT.insert("reminders", reminders.map((r) => ({ ...r, sent_by: m(r.sent_by)! }))));
  bump("assignment_changes", await dstT.insert("assignment_changes", assignmentChanges.map((c) => ({ ...c, from_staff_id: m(c.from_staff_id), to_staff_id: m(c.to_staff_id), changed_by: m(c.changed_by) }))));

  // Documents metadata + file copy list.
  const existingDocIds = new Set((await dstDb.query("SELECT id FROM documents WHERE application_id=$1", [appId])).rows.map((r) => r.id as string));
  const newDocs: Row[] = [];
  for (const d of documents) {
    if (existingDocIds.has(d.id)) {
      // Keep supersession/scan state aligned with the newer source for shared documents.
      if (!opts.isNew) {
        const cols = await dstT.columns("documents");
        if (cols.has("superseded_at")) await dstDb.query("UPDATE documents SET superseded_at=$2, superseded_by=$3, scan_status=$4, scan_detail=$5 WHERE id=$1", [d.id, d.superseded_at ?? null, d.superseded_by ?? null, d.scan_status, d.scan_detail ?? null]);
      }
      continue;
    }
    const docTpl = await targetOfferTemplate(src, app.applicant_type, d.template_id);
    newDocs.push({
      ...d,
      uploaded_by: m(d.uploaded_by) ?? m(app.initiator_id),
      app_version_id: d.app_version_id ?? null,
      template_id: docTpl,
      superseded_by: null,
    });
    docCopies.push({ id: d.id, key: d.storage_key, size: Number(d.size_bytes), sha: d.sha256, from: src });
  }
  bump("documents", await dstT.insert("documents", newDocs));
  const docSup = documents.filter((d) => d.superseded_by && newDocs.some((x) => x.id === d.id)).map((d) => ({ id: d.id, value: d.superseded_by }));
  if (docSup.length) await dstT.updateByValues("documents", "superseded_by", docSup);

  // Disbursements, instalments, closure events.
  bump("disbursements", await dstT.upsert("disbursements", disbursements.map((d) => ({ ...d, recorded_by: m(d.recorded_by)!, facility_id: undefined }))));
  bump("repayment_instalments", await dstT.insert("repayment_instalments", instalments.map((i) => ({ ...i, facility_id: undefined }))));
  bump("closure_events", await dstT.upsert("closure_events", closures.map((c) => ({ ...c, completed_by: m(c.completed_by)!, outbox_id: src === "a" ? null : null }))));

  // Restore circular references.
  if (app.current_version_id) await dstDb.query("UPDATE applications SET current_version_id=$2 WHERE id=$1", [appId, app.current_version_id]);
  if (app.active_correction_id) await dstDb.query("UPDATE applications SET active_correction_id=$2 WHERE id=$1", [appId, app.active_correction_id]);
  return { inserted };
}

async function main() {
  await aDb.connect(); await wDb.connect();
  console.log(`Source ARAF: ${ARAF_ENV} | Target WakeelBoost: ${WB_ENV} | Mode: ${APPLY ? "APPLY" : "DRY RUN (rollback)"}${SKIP_DOCS ? " | skip docs" : ""}`);
  await loadStaff();

  const aApps = (await aDb.query("SELECT id, ref, stage, status, updated_at, originator FROM applications WHERE workflow='WAKEELBOOST' ORDER BY created_at")).rows;
  const wApps = (await wDb.query("SELECT id, ref, stage, status, updated_at FROM applications ORDER BY created_at")).rows;
  const aById = new Map(aApps.map((r) => [r.id, r]));
  const wById = new Map(wApps.map((r) => [r.id, r]));
  const aOnly = aApps.filter((r) => !wById.has(r.id));
  const wOnly = wApps.filter((r) => !aById.has(r.id));
  const shared = aApps.filter((r) => wById.has(r.id));
  console.log(`ARAF WB ${aApps.length} | WB ${wApps.length} | shared ${shared.length} | ARAF-only ${aOnly.length} | WB-only ${wOnly.length}`);

  // Preflight: refs of ARAF-only must not collide in WB.
  const wRefs = new Set(wApps.map((r) => r.ref));
  const aToWRef = new Map<string, string>();
  for (const r of aOnly) {
    let ref = r.ref;
    if (wRefs.has(ref)) {
      let suffix = 1;
      do { ref = r.ref + (suffix === 1 ? "-A" : `-A${suffix}`); suffix++; } while (wRefs.has(ref));
    }
    wRefs.add(ref);
    aToWRef.set(r.id, ref);
  }
  console.log(`ARAF-only refs colliding with WakeelBoost (will suffix -A): ${aOnly.filter((r) => r.ref !== aToWRef.get(r.id)).length}`);

  // Shared cases: newer side wins (ignore tiny timestamp noise <= 1s).
  const aToWShared: string[] = [], wToAShared: string[] = [];
  for (const s of shared) {
    const x = aById.get(s.id)!, y = wById.get(s.id)!;
    const ta = new Date(x.updated_at).getTime(), tw = new Date(y.updated_at).getTime();
    if (ta > tw + 1000 || (Math.abs(ta - tw) <= 1000 && x.stage !== y.stage)) aToWShared.push(s.id);
    else if (tw > ta + 1000) wToAShared.push(s.id);
  }
  console.log(`Shared newer in ARAF -> WakeelBoost: ${aToWShared.length}; newer in WakeelBoost -> ARAF: ${wToAShared.length}`);

  // Copy ARAF-only applications into WakeelBoost.
  const aToWNewAll = aOnly.map((r) => r.id);
  const aToWNew = LIMIT > 0 ? aToWNewAll.slice(0, LIMIT) : aToWNewAll;
  if (NEW_ONLY) { aToWShared.length = 0; wToAShared.length = 0; }

  (globalThis as any).__aToWRef = aToWRef;
  (globalThis as any).__roleCache = new Map();
  for (const [tag, db] of [["a", aDb], ["w", wDb]] as const) {
    const set = new Set<string>();
    for (const r of (await db.query("SELECT staff_id, role FROM role_assignments WHERE active")).rows) set.add(r.staff_id + ":" + r.role);
    (globalThis as any).__roleCache.set(tag, set);
  }
  if (APPLY) {
    await aDb.query("BEGIN"); await wDb.query("BEGIN");
    try {
      const log: string[] = [];
      for (const id of aToWNew) {
        const r = await syncApp("a", id, { isNew: true });
        log.push(`A->W new ${aById.get(id)?.ref}: ${JSON.stringify(r.inserted)}`);
      }
      console.log(`A->W new apps done`);
      for (const id of aToWShared) {
        const r = await syncApp("a", id, { isNew: false });
        if (Object.keys(r.inserted).length) log.push(`A->W shared ${aById.get(id)?.ref}: ${JSON.stringify(r.inserted)}`);
      }
      console.log(`A->W shared done; W->A shared ${wToAShared.length}`);
      for (const id of wToAShared) {
        const r = await syncApp("w", id, { isNew: false });
        if (Object.keys(r.inserted).length) log.push(`W->A shared ${wById.get(id)?.ref}: ${JSON.stringify(r.inserted)}`);
      }
      // Bump reference sequences past imported refs.
      const maxRef = (refs: string[]) => refs.reduce((m, r) => { const n = Number(/(\d+)$/.exec(r ?? "")?.[1] ?? 0); return Math.max(m, n); }, 0);
      const wMax = Math.max(maxRef((await wDb.query("SELECT ref FROM applications")).rows.map((r) => r.ref)), maxRef(aToWNew.map((id) => aById.get(id)?.ref)));
      const curW = Number((await wDb.query("SELECT last_value FROM application_ref_seq")).rows[0].last_value);
      if (wMax > curW) await wDb.query("SELECT setval('application_ref_seq', $1, true)", [wMax]);
      const aMax = maxRef((await aDb.query("SELECT ref FROM applications")).rows.map((r) => r.ref));
      const curA = Number((await aDb.query("SELECT last_value FROM application_ref_seq")).rows[0].last_value);
      if (aMax > curA) await aDb.query("SELECT setval('application_ref_seq', $1, true)", [aMax]);
      for (const line of log) console.log(line);
      await aDb.query("COMMIT"); await wDb.query("COMMIT");
      console.log("Database reconciliation committed.");
    } catch (e) {
      await aDb.query("ROLLBACK").catch(() => undefined); await wDb.query("ROLLBACK").catch(() => undefined);
      throw e;
    }
  } else {
    await aDb.query("BEGIN"); await wDb.query("BEGIN");
    try {
      let count = 0;
      for (const id of aToWNew) { const r = await syncApp("a", id, { isNew: true }); if (Object.keys(r.inserted).length) count++; }
      for (const id of aToWShared) await syncApp("a", id, { isNew: false });
      for (const id of wToAShared) await syncApp("w", id, { isNew: false });
      console.log(`Dry run: prepared ${count} ARAF-only apps plus shared updates; changes rolled back. Pending S3 copies: ${docCopies.length} objects.`);
    } finally {
      await aDb.query("ROLLBACK").catch(() => undefined); await wDb.query("ROLLBACK").catch(() => undefined);
    }
  }

  if (APPLY && !SKIP_DOCS) {
    const r = await copyObjects();
    console.log(`S3 copy: ${r.copied} copied, ${r.skipped} already present, ${r.failed} failed.`);
    if (r.failed) throw new Error("Some document objects failed to copy.");
  } else if (docCopies.length) {
    console.log(`S3 copies pending (dry run): ${docCopies.length}`);
  }
  await aDb.end(); await wDb.end();
}
main().catch((e) => { console.error("\nRECONCILIATION FAILED:", e instanceof Error ? e.message : e); process.exitCode = 1; });
