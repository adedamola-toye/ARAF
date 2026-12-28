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
import { spawnSync } from "node:child_process";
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

function loadEnv(file: string, prefix = ""): Env {
  const p = path.resolve(process.cwd(), file);
  if (existsSync(p)) {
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
  const out: Env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (!prefix) out[k] = v;
    else if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  if (out.DATABASE_URL) return out;
  throw new Error(`Missing env file ${file} and no ${prefix}DATABASE_URL in the environment`);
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
const wEnv = loadEnv(WB_ENV, "WB_");
const aDb = pgClient(aEnv.DATABASE_URL);
const wDb = pgClient(wEnv.DATABASE_URL);

const aFieldKey = key32(aEnv.FIELD_ENCRYPTION_KEY, "ARAF FIELD_ENCRYPTION_KEY");
const wFieldKey = key32(wEnv.FIELD_ENCRYPTION_KEY, "WB FIELD_ENCRYPTION_KEY");
const wPrevFieldKeys = (wEnv.FIELD_ENCRYPTION_KEYS_PREVIOUS ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => key32(x, "WB previous field key"));
const wHmacKey = key32(wEnv.APP_HMAC_KEY, "WB APP_HMAC_KEY");

const keyFp = (k: Buffer) => createHash("sha256").update(k).digest("hex").slice(0, 12);

function decryptField(enc: string, keys: Buffer[], ctx = ""): string {
  const [v, iv, tag, ct] = enc.split(":");
  if (v !== "v1") throw new Error(`Unknown field encryption version ${v}${ctx ? ` (${ctx})` : ""}`);
  let last: unknown;
  for (const key of keys) {
    try {
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
    } catch (e) { last = e; }
  }
  const reason = last instanceof Error ? last.message : "decryption failed";
  throw new Error(`${reason}${ctx ? ` (${ctx})` : ""}; key fingerprints tried: [${keys.map(keyFp).join(", ")}]`);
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
    const keySet = new Set<string>();
    for (const r of rows) for (const k of Object.keys(r)) if (cols.has(k) && r[k] !== undefined) keySet.add(k);
    const keys = [...keySet];
    if (!keys.length) return 0;
    let n = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((r) => `(${keys.map((k) => { const v = r[k] ?? null; params.push(v !== null && json.has(k) ? JSON.stringify(v) : v); return "$" + params.length; }).join(",")})`);
      try {
        const res = await this.db.query(`INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(",")}) VALUES ${tuples.join(",")} ON CONFLICT DO NOTHING`, params);
        n += res.rowCount ?? 0;
      } catch (e) {
        throw new Error(`insert ${table} failed (${chunk.length} rows, sample id=${chunk[0]?.id}): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return n;
  }
  async upsert(table: string, rows: Row[], key = "id"): Promise<number> {
    if (!rows.length) return 0;
    const cols = await this.columns(table);
    const json = await this.json(table);
    const keySet = new Set<string>();
    for (const r of rows) for (const k of Object.keys(r)) if (cols.has(k) && r[k] !== undefined) keySet.add(k);
    const keys = [...keySet];
    if (!keys.length) return 0;
    const updateCols = keys.filter((k) => k !== key && k !== "seq");
    let n = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((r) => `(${keys.map((k) => { const v = r[k] ?? null; params.push(v !== null && json.has(k) ? JSON.stringify(v) : v); return "$" + params.length; }).join(",")})`);
      const conflict = updateCols.length ? `DO UPDATE SET ${updateCols.map((k) => `${quoteIdent(k)} = EXCLUDED.${quoteIdent(k)}`).join(", ")}` : "DO NOTHING";
      try {
        const res = await this.db.query(`INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(",")}) VALUES ${tuples.join(",")} ON CONFLICT (${quoteIdent(key)}) ${conflict}`, params);
        n += res.rowCount ?? 0;
      } catch (e) {
        throw new Error(`upsert ${table} failed (${chunk.length} rows, sample id=${chunk[0]?.id}): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return n;
  }
  async updateByValues(table: string, column: string, values: { id: string; value: string }[]): Promise<number> {
    let n = 0;
    for (let i = 0; i < values.length; i += BATCH) {
      const chunk = values.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((v) => { params.push(v.id, v.value); return `($${params.length - 1}::uuid, $${params.length}::uuid)`; });
      try {
        const res = await this.db.query(`UPDATE ${quoteIdent(table)} t SET ${quoteIdent(column)} = v.value FROM (VALUES ${tuples.join(",")}) AS v(id, value) WHERE t.id = v.id`, params);
        n += res.rowCount ?? 0;
      } catch (e) {
        throw new Error(`update ${table}.${column} failed (${chunk.length} rows, sample id=${chunk[0]?.id}): ${e instanceof Error ? e.message : String(e)}`);
      }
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

// ---------------------------------------------------------------- bulk source cache
interface SourceData {
  apps: Map<string, Row>;
  versions: Map<string, Row[]>;
  directors: Map<string, Row[]>;
  tasks: Map<string, Row[]>;
  decisions: Map<string, Row[]>;
  corrections: Map<string, Row[]>;
  assessments: Map<string, Row[]>;
  reminders: Map<string, Row[]>;
  documents: Map<string, Row[]>;
  disbursements: Map<string, Row[]>;
  instalments: Map<string, Row[]>;
  closures: Map<string, Row[]>;
  assignmentChanges: Map<string, Row[]>;
}
const emptySource = (): SourceData => ({
  apps: new Map(), versions: new Map(), directors: new Map(), tasks: new Map(), decisions: new Map(), corrections: new Map(),
  assessments: new Map(), reminders: new Map(), documents: new Map(), disbursements: new Map(), instalments: new Map(), closures: new Map(), assignmentChanges: new Map(),
});
const srcCache: Record<"a" | "w", SourceData> = { a: emptySource(), w: emptySource() };
function groupRows(rows: Row[], key: string): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const r of rows) {
    const k = String(r[key]);
    const list = out.get(k);
    if (list) list.push(r); else out.set(k, [r]);
  }
  return out;
}
async function preloadSource(src: "a" | "w", ids: string[]): Promise<void> {
  const cache = srcCache[src];
  for (const m of Object.values(cache)) m.clear();
  if (!ids.length) return;
  const db = src === "a" ? aDb : wDb;
  const apps = (await db.query("SELECT * FROM applications WHERE id = ANY($1::uuid[])", [ids])).rows;
  for (const r of apps) cache.apps.set(r.id, r);
  cache.versions = groupRows((await db.query("SELECT * FROM application_versions WHERE application_id = ANY($1::uuid[]) ORDER BY version_no", [ids])).rows, "application_id");
  cache.directors = groupRows(
    (await db.query("SELECT d.* FROM application_directors d JOIN application_versions v ON v.id=d.version_id WHERE v.application_id = ANY($1::uuid[]) ORDER BY d.version_id, d.position", [ids])).rows,
    "version_id",
  );
  cache.tasks = groupRows((await db.query("SELECT * FROM tasks WHERE application_id = ANY($1::uuid[]) ORDER BY seq", [ids])).rows, "application_id");
  cache.decisions = groupRows((await db.query("SELECT * FROM decisions WHERE application_id = ANY($1::uuid[]) ORDER BY seq", [ids])).rows, "application_id");
  cache.corrections = groupRows((await db.query("SELECT * FROM corrections WHERE application_id = ANY($1::uuid[]) ORDER BY seq", [ids])).rows, "application_id");
  cache.assessments = groupRows((await db.query("SELECT * FROM credit_assessments WHERE application_id = ANY($1::uuid[]) ORDER BY created_at", [ids])).rows, "application_id");
  cache.reminders = groupRows((await db.query("SELECT * FROM reminders WHERE application_id = ANY($1::uuid[]) ORDER BY sent_at", [ids])).rows, "application_id");
  cache.documents = groupRows((await db.query("SELECT * FROM documents WHERE application_id = ANY($1::uuid[]) ORDER BY uploaded_at", [ids])).rows, "application_id");
  cache.disbursements = groupRows((await db.query("SELECT * FROM disbursements WHERE application_id = ANY($1::uuid[]) ORDER BY recorded_at", [ids])).rows, "application_id");
  cache.instalments = groupRows((await db.query("SELECT * FROM repayment_instalments WHERE application_id = ANY($1::uuid[]) ORDER BY seq", [ids])).rows, "application_id");
  cache.closures = groupRows((await db.query("SELECT * FROM closure_events WHERE application_id = ANY($1::uuid[]) ORDER BY completed_at", [ids])).rows, "application_id");
  cache.assignmentChanges = groupRows(
    (await db.query("SELECT ac.*, t.application_id FROM assignment_changes ac JOIN tasks t ON t.id=ac.task_id WHERE t.application_id = ANY($1::uuid[])", [ids])).rows,
    "application_id",
  );
}

// ---------------------------------------------------------------- customers
const aCustomers = new Map<string, Row>();
const wCustomers = new Map<string, Row>();
async function loadCustomers() {
  aCustomers.clear(); wCustomers.clear();
  for (const r of (await aDb.query("SELECT * FROM customers")).rows) aCustomers.set(r.id, r);
  for (const r of (await wDb.query("SELECT * FROM customers")).rows) wCustomers.set(r.id, r);
}

// ---------------------------------------------------------------- bulk target state & writes
interface TargetDocs {
  ids: Set<string>;
  used: Set<string>;
  maxVersion: Map<string, number>;
}
interface TargetState {
  versions: Map<string, Row[]>;
  openTasks: Map<string, string[]>;
  docs: Map<string, TargetDocs>;
}
const emptyTargetState = (): TargetState => ({ versions: new Map(), openTasks: new Map(), docs: new Map() });
const targetCache: Record<"a" | "w", TargetState> = { a: emptyTargetState(), w: emptyTargetState() };
async function preloadTarget(tag: "a" | "w", ids: string[]): Promise<void> {
  const db = tag === "a" ? aDb : wDb;
  if (!ids.length) return;
  targetCache[tag].versions = groupRows((await db.query("SELECT id, application_id, version_no FROM application_versions WHERE application_id = ANY($1::uuid[]) ORDER BY version_no", [ids])).rows, "application_id");
  const open = await db.query("SELECT id, application_id FROM tasks WHERE application_id = ANY($1::uuid[]) AND status='OPEN'", [ids]);
  const openMap = new Map<string, string[]>();
  for (const r of open.rows) {
    const list = openMap.get(r.application_id) ?? [];
    list.push(r.id);
    openMap.set(r.application_id, list);
  }
  targetCache[tag].openTasks = openMap;
  const docs = await db.query("SELECT id, application_id, slot, version_no FROM documents WHERE application_id = ANY($1::uuid[])", [ids]);
  const docMap = new Map<string, TargetDocs>();
  for (const r of docs.rows) {
    let entry = docMap.get(r.application_id);
    if (!entry) { entry = { ids: new Set(), used: new Set(), maxVersion: new Map() }; docMap.set(r.application_id, entry); }
    entry.ids.add(r.id);
    const slot = String(r.slot ?? "");
    const vno = Number(r.version_no ?? 0);
    entry.used.add(`${slot}|${vno}`);
    entry.maxVersion.set(slot, Math.max(entry.maxVersion.get(slot) ?? 0, vno));
  }
  targetCache[tag].docs = docMap;
}

interface BatchState {
  appInserts: Row[];
  taskCancels: { id: string; at: unknown }[];
  versions: Row[];
  dirs: Row[];
  tasks: Row[];
  decisions: Row[];
  corrections: Row[];
  corrParents: { id: string; value: string }[];
  assessments: Row[];
  reminders: Row[];
  assignmentChanges: Row[];
  docUpdates: { id: string; superseded_at: unknown; superseded_by: string | null; scan_status: string; scan_detail: unknown }[];
  documents: Row[];
  docSup: { id: string; value: string }[];
  disbursements: Row[];
  instalments: Row[];
  closures: Row[];
  restores: { id: string; cv: string | null; ac: string | null }[];
}
const emptyBatch = (): BatchState => ({
  appInserts: [], taskCancels: [], versions: [], dirs: [], tasks: [], decisions: [], corrections: [], corrParents: [], assessments: [],
  reminders: [], assignmentChanges: [], docUpdates: [], documents: [], docSup: [], disbursements: [], instalments: [], closures: [], restores: [],
});

// ---------------------------------------------------------------- staff & roles
const aStaffAll = new Map<string, { id: string; email: string }>();
const wStaffAll = new Map<string, { id: string; email: string }>();
const wStaffByEmail = new Map<string, string>();
const aStaffByEmail = new Map<string, string>();
const activeRolesByStaff = { a: new Map<string, Row[]>(), w: new Map<string, Row[]>() };

async function loadStaff() {
  for (const r of (await aDb.query("SELECT id, email FROM staff")).rows) { aStaffAll.set(r.id, r); aStaffByEmail.set(r.email, r.id); }
  for (const r of (await wDb.query("SELECT id, email FROM staff")).rows) { wStaffAll.set(r.id, r); wStaffByEmail.set(r.email, r.id); }
  for (const [tag, db] of [["a", aDb], ["w", wDb]] as const) {
    for (const r of (await db.query("SELECT * FROM role_assignments WHERE active")).rows) {
      const list = activeRolesByStaff[tag].get(r.staff_id) ?? [];
      list.push(r);
      activeRolesByStaff[tag].set(r.staff_id, list);
    }
  }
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
      const newId = src === "a" ? randomUUID() : (dstAll.has(r.id) ? randomUUID() : r.id);
      const targetId = newId;
      map.set(r.id, targetId);
      created.push({ ...r, id: targetId, created_by: null });
      if (src === "a") wStaffAll.set(targetId, { id: targetId, email: r.email }); else aStaffAll.set(targetId, { id: targetId, email: r.email });
      dstByEmail.set(r.email, targetId);
      srcByEmail.set(r.email, r.id);
    }
    const dstT = src === "a" ? wTarget : aTarget;
    await dstT.insert("staff", created);
  }
  // Ensure active role assignments exist in target for referenced staff.
  const dstT = src === "a" ? wTarget : aTarget;
  const roleRows = wanted.flatMap((id) => activeRolesByStaff[src].get(id) ?? []);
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
  const cached = srcCache[src].versions.get(app.id);
  const v = cached?.length ? cached[cached.length - 1] : (await db.query("SELECT * FROM application_versions WHERE application_id=$1 ORDER BY version_no DESC LIMIT 1", [app.id])).rows[0];
  let identity: string | null = null;
  if (app.applicant_type === "LIMITED") {
    const reg = String(v?.data?.registrationNumber ?? "").trim().toUpperCase();
    identity = reg ? `RC:${reg}` : null;
  } else if (v?.bvn_enc) {
    identity = `BVN:${decryptField(v.bvn_enc, keys, `ARAF ${app.ref ?? app.id} version ${v.version_no ?? "?"} bvn_enc`)}`;
  }
  return { type: app.applicant_type, identity };
}

let wCustomerByHash: Map<string, string> | null = null;
async function copyCustomerToW(apps: Row[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = [...new Set(apps.map((a) => a.customer_id).filter(Boolean))];
  if (!ids.length) return map;
  if (!wCustomerByHash) {
    wCustomerByHash = new Map();
    for (const c of wCustomers.values()) if (c.identity_hash) wCustomerByHash.set(c.identity_hash, c.id);
  }
  const byHash = wCustomerByHash;
  const toInsert: Row[] = [];
  for (const id of ids) {
    const c = aCustomers.get(id);
    if (!c) continue;
    const app = apps.find((x) => x.customer_id === c.id);
    const ident = app ? await identityForApp("a", app) : null;
    const hash = ident?.identity ? hmacWith(wHmacKey, ident.identity) : null;
    const hit = hash ? byHash.get(hash) : null;
    if (hit) { map.set(c.id, hit); continue; }
    const newId = wCustomers.has(c.id) ? randomUUID() : c.id;
    map.set(c.id, newId);
    if (hash) byHash.set(hash, newId);
    const row = { ...c, id: newId, identity_hash: hash };
    wCustomers.set(newId, row);
    toInsert.push(row);
  }
  if (toInsert.length) await wTarget.insert("customers", toInsert);
  return map;
}

/** Re-encrypt version/director identifiers and recompute material digest for the opposite database. */
function convertVersion(v: Row, directors: Row[], src: "a" | "w", applicantType: string, staffMap: Map<string, string>, ctx: string): { version: Row; dirs: Row[] } {
  const srcKeys = src === "a" ? [aFieldKey] : [wFieldKey, ...wPrevFieldKeys];
  const dstKey = src === "a" ? wFieldKey : aFieldKey;
  const bvn = v.bvn_enc ? decryptField(v.bvn_enc, srcKeys, `${ctx} version ${v.version_no ?? "?"} (${v.id}) bvn_enc`) : null;
  const tin = v.tin_enc ? decryptField(v.tin_enc, srcKeys, `${ctx} version ${v.version_no ?? "?"} (${v.id}) tin_enc`) : null;
  const nin = src === "w" && v.nin_enc ? decryptField(v.nin_enc, srcKeys, `${ctx} version ${v.version_no ?? "?"} (${v.id}) nin_enc`) : null;
  const dirsPlain = directors.map((d) => ({
    fullName: d.full_name,
    bvn: d.bvn_enc ? decryptField(d.bvn_enc, srcKeys, `${ctx} version ${v.version_no ?? "?"} director pos ${d.position ?? "?"} (${d.id}) bvn_enc`) : "",
    nin: src === "w" && d.nin_enc ? decryptField(d.nin_enc, srcKeys, `${ctx} version ${v.version_no ?? "?"} director pos ${d.position ?? "?"} (${d.id}) nin_enc`) : null,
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

const activeTemplateCache = new Map<"a" | "w", { rows: Row[]; hasDocType: boolean }>();
const sourceTemplateCache = new Map<string, Row | null>();
async function targetOfferTemplate(src: "a" | "w", applicantType: string, templateId: string | null): Promise<string | null> {
  const srcDb = src === "a" ? aDb : wDb;
  const dstDb = src === "a" ? wDb : aDb;
  const srcTarget = src === "a" ? aTarget : wTarget;
  const dstTarget = src === "a" ? wTarget : aTarget;
  const srcCols = await srcTarget.columns("offer_templates");
  const dstCols = await dstTarget.columns("offer_templates");
  let t: Row | undefined;
  if (templateId) {
    const cacheKey = `${src}:${templateId}`;
    if (sourceTemplateCache.has(cacheKey)) {
      t = sourceTemplateCache.get(cacheKey) ?? undefined;
    } else {
      const fields = ["id", "name", "format", "applicant_type", ...(srcCols.has("doc_type") ? ["doc_type"] : [])];
      t = (await srcDb.query(`SELECT ${fields.join(", ")} FROM offer_templates WHERE id=$1`, [templateId])).rows[0];
      sourceTemplateCache.set(cacheKey, t ?? null);
    }
  }
  let dstCache = activeTemplateCache.get(src === "a" ? "w" : "a");
  if (!dstCache) {
    const active = dstCols.has("doc_type") ? "doc_type" : "NULL::text AS doc_type";
    const rows = (
      await dstDb.query(`SELECT id, name, format, applicant_type, ${active} FROM offer_templates WHERE status='ACTIVE' ORDER BY activated_at DESC NULLS LAST, created_at DESC`)
    ).rows as Row[];
    dstCache = { rows, hasDocType: dstCols.has("doc_type") };
    activeTemplateCache.set(src === "a" ? "w" : "a", dstCache);
  }
  const dstTemplates = dstCache.rows;
  if (!t) {
    let candidate = applicantType ? dstTemplates.find((x) => x.applicant_type === applicantType) : undefined;
    candidate ??= dstTemplates.find((x) => x.doc_type === "OFFER_LETTER") ?? dstTemplates[0];
    return candidate?.id ?? null;
  }
  const wantName = String(t.name ?? "").trim().toLowerCase();
  const wantDocType = t.doc_type ?? "OFFER_LETTER";
  const matches =
    dstTemplates.find(
      (x) =>
        String(x.name ?? "").trim().toLowerCase() === wantName &&
        (x.format ?? null) === (t.format ?? null) &&
        (x.applicant_type ?? null) === (t.applicant_type ?? null) &&
        (!dstCache!.hasDocType || (x.doc_type ?? "OFFER_LETTER") === wantDocType),
    ) ??
    dstTemplates.find((x) => (x.applicant_type ?? null) === (t.applicant_type ?? applicantType) && (!dstCache!.hasDocType || (x.doc_type ?? "OFFER_LETTER") === wantDocType)) ??
    dstTemplates.find((x) => (x.applicant_type ?? null) === (t.applicant_type ?? applicantType)) ??
    (t.applicant_type || applicantType ? dstTemplates.find((x) => x.doc_type === "OFFER_LETTER" && x.applicant_type) : undefined);
  return matches?.id ?? null;
}

/** Copy one application aggregate from source DB into target DB (new rows; existing rows for shared apps are upserted). */
async function syncApp(src: "a" | "w", appId: string, opts: { isNew: boolean }, batch: BatchState): Promise<{ inserted: Record<string, number> }> {
  const srcDb = src === "a" ? aDb : wDb;
  const dstDb = src === "a" ? wDb : aDb;
  const dstTag: "a" | "w" = src === "a" ? "w" : "a";
  const dstT = src === "a" ? wTarget : aTarget;
  const inserted: Record<string, number> = {};
  const bump = (k: string, n: number) => { if (n) inserted[k] = (inserted[k] ?? 0) + n; };

  const cache = srcCache[src];
  const app = cache.apps.get(appId) ?? (await srcDb.query("SELECT * FROM applications WHERE id=$1", [appId])).rows[0];
  if (!app) throw new Error(`Application ${appId} missing in source ${src}`);
  const versions = cache.versions.get(appId) ?? (await srcDb.query("SELECT * FROM application_versions WHERE application_id=$1 ORDER BY version_no", [appId])).rows;
  const directors = versions.flatMap((v) => cache.directors.get(v.id) ?? []);
  const tasks = cache.tasks.get(appId) ?? (await srcDb.query("SELECT * FROM tasks WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const decisions = cache.decisions.get(appId) ?? (await srcDb.query("SELECT * FROM decisions WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const corrections = cache.corrections.get(appId) ?? (await srcDb.query("SELECT * FROM corrections WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const assessments = cache.assessments.get(appId) ?? (await srcDb.query("SELECT * FROM credit_assessments WHERE application_id=$1 ORDER BY created_at", [appId])).rows;
  const reminders = cache.reminders.get(appId) ?? (await srcDb.query("SELECT * FROM reminders WHERE application_id=$1 ORDER BY sent_at", [appId])).rows;
  const documents = cache.documents.get(appId) ?? (await srcDb.query("SELECT * FROM documents WHERE application_id=$1 ORDER BY uploaded_at", [appId])).rows;
  const disbursements = cache.disbursements.get(appId) ?? (await srcDb.query("SELECT * FROM disbursements WHERE application_id=$1", [appId])).rows;
  const instalments = cache.instalments.get(appId) ?? (await srcDb.query("SELECT * FROM repayment_instalments WHERE application_id=$1 ORDER BY seq", [appId])).rows;
  const closures = cache.closures.get(appId) ?? (await srcDb.query("SELECT * FROM closure_events WHERE application_id=$1", [appId])).rows;
  const assignmentChanges = cache.assignmentChanges.get(appId) ?? [];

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
  const templateId = app.offer_template_id ? await targetOfferTemplate(src, app.applicant_type, app.offer_template_id) : null;

  const targetStatus = (value: string): string =>
    dstDb === wDb && ["COMPLETED", "WITHDRAWN", "EXPIRED"].includes(value) ? "CLOSED" : value;
  const targetInitiatorRole = (value: string): string => {
    if (dstDb !== wDb) return value;
    const allowed = ["RM", "ANM", "MERCHANT_OFFICER", "MERCHANT_OFFICER_LEAD", "MERCHANT_HEAD"];
    if (allowed.includes(value)) return value;
    if (value === "MERCHANT_OFFICER_HEAD" || value === "UNIT_HEAD") return "MERCHANT_HEAD";
    if (value === "TEAM_LEAD") return "MERCHANT_OFFICER_LEAD";
    return "ANM";
  };

  // Application row.
  const appRow: Row = {
    ...app,
    status: targetStatus(app.status),
    initiator_role: targetInitiatorRole(app.initiator_role),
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
    offer_template_id: templateId ?? (opts.isNew ? null : undefined),
    current_version_id: null,
    active_correction_id: null,
  };
  if (opts.isNew) {
    delete appRow.workflow;
    batch.appInserts.push(appRow);
    bump("applications", 1);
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

  // Versions and directors. The two databases may have diverged numbering for a shared case, so an
  // incoming version whose version_no is already taken is appended at the next free number.
  const targetVersions = targetCache[dstTag].versions.get(appId) ?? [];
  const existingVersions = new Set(targetVersions.map((r) => r.id as string));
  const usedVersionNos = new Set(targetVersions.map((r) => Number(r.version_no)));
  let maxVersionNo = targetVersions.reduce((m, r) => Math.max(m, Number(r.version_no)), 0);
  const newVersions: Row[] = [], newDirs: Row[] = [];
  for (const v of versions) {
    if (existingVersions.has(v.id)) continue;
    const dirs = directors.filter((d) => d.version_id === v.id);
    const c = convertVersion(v, dirs, src, app.applicant_type, map, `${src === "a" ? "ARAF" : "WB"} ${app.ref ?? appId}`);
    let vno = Number(c.version.version_no);
    if (usedVersionNos.has(vno)) {
      vno = ++maxVersionNo;
      while (usedVersionNos.has(vno)) vno = ++maxVersionNo;
      c.version.version_no = vno;
    }
    usedVersionNos.add(vno);
    maxVersionNo = Math.max(maxVersionNo, vno);
    newVersions.push(c.version);
    newDirs.push(...c.dirs);
  }
  if (newVersions.length) { batch.versions.push(...newVersions); bump("application_versions", newVersions.length); }
  if (newDirs.length) { batch.dirs.push(...newDirs); bump("application_directors", newDirs.length); }

  // Tasks: upsert source tasks and cancel target-only open tasks.
  const srcTaskIds = new Set(tasks.map((t) => t.id));
  for (const taskId of targetCache[dstTag].openTasks.get(appId) ?? []) {
    if (!srcTaskIds.has(taskId)) batch.taskCancels.push({ id: taskId, at: app.updated_at });
  }
  const taskRows = tasks.map((t) => ({ ...t, seq: undefined, assignee_id: m(t.assignee_id), completed_by: m(t.completed_by), version_id: t.version_id ?? null }));
  if (taskRows.length) { batch.tasks.push(...taskRows); bump("tasks", taskRows.length); }

  // Decisions (immutable; insert missing only). ARAF's decisions table needs decision_kind.
  const decRows = decisions.map((d) => ({
    ...d,
    seq: undefined,
    actor_id: m(d.actor_id)!,
    version_id: d.version_id ?? null,
    assessment_id: d.assessment_id ?? null,
    ...(src === "w" ? { decision_kind: decisionKind(d) } : {}),
  }));
  if (decRows.length) { batch.decisions.push(...decRows); bump("decisions", decRows.length); }

  // Corrections.
  const corrRows = corrections.map((c) => ({ ...c, seq: undefined, parent_id: null, from_assignee_id: m(c.from_assignee_id), requested_by: m(c.requested_by)!, recipient_id: src === "a" ? undefined : null }));
  if (corrRows.length) { batch.corrections.push(...corrRows); bump("corrections", corrRows.length); }
  const corrParents = corrections.filter((c) => c.parent_id).map((c) => ({ id: c.id, value: c.parent_id }));
  if (corrParents.length) batch.corrParents.push(...corrParents);

  // Assessments, reminders, assignment changes.
  const assessRows = assessments.map((a) => ({ ...a, assessor_id: m(a.assessor_id)!, pricing_settings_id: null }));
  if (assessRows.length) { batch.assessments.push(...assessRows); bump("credit_assessments", assessRows.length); }
  const reminderRows = reminders.map((r) => ({ ...r, sent_by: m(r.sent_by)! }));
  if (reminderRows.length) { batch.reminders.push(...reminderRows); bump("reminders", reminderRows.length); }
  const assignRows = assignmentChanges.map((c) => ({ ...c, from_staff_id: m(c.from_staff_id), to_staff_id: m(c.to_staff_id), changed_by: m(c.changed_by) }));
  if (assignRows.length) { batch.assignmentChanges.push(...assignRows); bump("assignment_changes", assignRows.length); }

  // Documents metadata + file copy list.
  const targetDocs = targetCache[dstTag].docs.get(appId) ?? { ids: new Set<string>(), used: new Set<string>(), maxVersion: new Map<string, number>() };
  const existingDocIds = targetDocs.ids;
  const newDocs: Row[] = [];
  const docCols = await dstT.columns("documents");
  for (const d of documents) {
    if (existingDocIds.has(d.id)) {
      // Keep supersession/scan state aligned with the newer source for shared documents.
      if (!opts.isNew && docCols.has("superseded_at")) {
        batch.docUpdates.push({
          id: d.id,
          superseded_at: d.superseded_at ?? null,
          superseded_by: d.superseded_by ?? null,
          scan_status: d.scan_status ?? null,
          scan_detail: d.scan_detail ?? null,
        });
      }
      continue;
    }
    const docTpl = await targetOfferTemplate(src, app.applicant_type, d.template_id);
    const slot = String(d.slot ?? "");
    let vno = Number(d.version_no ?? 1);
    if (targetDocs.used.has(`${slot}|${vno}`)) {
      let next = targetDocs.maxVersion.get(slot) ?? vno;
      do { next++; } while (targetDocs.used.has(`${slot}|${next}`));
      vno = next;
    }
    targetDocs.used.add(`${slot}|${vno}`);
    targetDocs.maxVersion.set(slot, Math.max(targetDocs.maxVersion.get(slot) ?? 0, vno));
    existingDocIds.add(d.id);
    newDocs.push({
      ...d,
      version_no: vno,
      uploaded_by: m(d.uploaded_by) ?? m(app.initiator_id),
      app_version_id: d.app_version_id ?? null,
      template_id: docTpl,
      superseded_by: null,
    });
    docCopies.push({ id: d.id, key: d.storage_key, size: Number(d.size_bytes), sha: d.sha256, from: src });
  }
  if (newDocs.length) { batch.documents.push(...newDocs); bump("documents", newDocs.length); }
  const docSup = documents.filter((d) => d.superseded_by && newDocs.some((x) => x.id === d.id)).map((d) => ({ id: d.id, value: d.superseded_by }));
  if (docSup.length) batch.docSup.push(...docSup);

  // Disbursements, instalments, closure events.
  const disbRows = disbursements.map((d) => ({ ...d, recorded_by: m(d.recorded_by)!, facility_id: undefined }));
  if (disbRows.length) { batch.disbursements.push(...disbRows); bump("disbursements", disbRows.length); }
  const instRows = instalments.map((i) => ({ ...i, facility_id: undefined }));
  if (instRows.length) { batch.instalments.push(...instRows); bump("repayment_instalments", instRows.length); }
  const closureRows = closures.map((c) => ({ ...c, completed_by: m(c.completed_by)!, outbox_id: null }));
  if (closureRows.length) { batch.closures.push(...closureRows); bump("closure_events", closureRows.length); }

  // Restore circular references.
  if (app.current_version_id || app.active_correction_id) {
    batch.restores.push({ id: appId, cv: app.current_version_id ?? null, ac: app.active_correction_id ?? null });
  }
  return { inserted };
}

async function flushBatch(tag: "a" | "w", b: BatchState): Promise<Record<string, number>> {
  const db = tag === "a" ? aDb : wDb;
  const t = tag === "a" ? aTarget : wTarget;
  const out: Record<string, number> = {};
  const add = (k: string, n: number) => { if (n) out[k] = (out[k] ?? 0) + n; };

  if (b.appInserts.length) add("applications", await t.insert("applications", b.appInserts));

  if (b.taskCancels.length) {
    for (let i = 0; i < b.taskCancels.length; i += BATCH) {
      const chunk = b.taskCancels.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((x) => { params.push(x.id, x.at); return `($${params.length - 1}::uuid, $${params.length}::timestamptz)`; });
      const res = await db.query(
        `UPDATE tasks t SET status='CANCELLED', completed_at=v.at, outcome='SUPERSEDED' FROM (VALUES ${tuples.join(",")}) AS v(id, at) WHERE t.id=v.id AND t.status='OPEN'`,
        params,
      );
      add("task_cancels", res.rowCount ?? 0);
    }
  }
  if (b.versions.length) add("application_versions", await t.insert("application_versions", b.versions));
  if (b.dirs.length) add("application_directors", await t.insert("application_directors", b.dirs));
  if (b.tasks.length) add("tasks", await t.upsert("tasks", b.tasks));
  if (b.decisions.length) add("decisions", await t.insert("decisions", b.decisions));
  if (b.corrections.length) add("corrections", await t.upsert("corrections", b.corrections));
  if (b.corrParents.length) add("corrections_parent", await t.updateByValues("corrections", "parent_id", b.corrParents));
  if (b.assessments.length) add("credit_assessments", await t.upsert("credit_assessments", b.assessments));
  if (b.reminders.length) add("reminders", await t.insert("reminders", b.reminders));
  if (b.assignmentChanges.length) add("assignment_changes", await t.insert("assignment_changes", b.assignmentChanges));

  if (b.documents.length) add("documents", await t.insert("documents", b.documents));
  if (b.docUpdates.length) {
    for (let i = 0; i < b.docUpdates.length; i += BATCH) {
      const chunk = b.docUpdates.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((x) => {
        params.push(x.id, x.superseded_at, x.superseded_by, x.scan_status, x.scan_detail);
        return `($${params.length - 4}::uuid, $${params.length - 3}::timestamptz, $${params.length - 2}::uuid, $${params.length - 1}::text, $${params.length}::text)`;
      });
      const res = await db.query(
        `UPDATE documents d SET superseded_at=v.superseded_at, superseded_by=v.superseded_by, scan_status=v.scan_status, scan_detail=v.scan_detail
           FROM (VALUES ${tuples.join(",")}) AS v(id, superseded_at, superseded_by, scan_status, scan_detail) WHERE d.id=v.id`,
        params,
      );
      add("documents_updated", res.rowCount ?? 0);
    }
  }
  if (b.docSup.length) add("documents_superseded", await t.updateByValues("documents", "superseded_by", b.docSup));
  if (b.disbursements.length) add("disbursements", await t.upsert("disbursements", b.disbursements));
  if (b.instalments.length) add("repayment_instalments", await t.insert("repayment_instalments", b.instalments));
  if (b.closures.length) add("closure_events", await t.upsert("closure_events", b.closures));

  if (b.restores.length) {
    for (let i = 0; i < b.restores.length; i += BATCH) {
      const chunk = b.restores.slice(i, i + BATCH);
      const params: unknown[] = [];
      const tuples = chunk.map((x) => {
        params.push(x.id, x.cv, x.ac);
        return `($${params.length - 2}::uuid, $${params.length - 1}::uuid, $${params.length}::uuid)`;
      });
      const res = await db.query(
        `UPDATE applications a SET current_version_id=v.cv, active_correction_id=v.ac FROM (VALUES ${tuples.join(",")}) AS v(id, cv, ac) WHERE a.id=v.id`,
        params,
      );
      add("applications_restored", res.rowCount ?? 0);
    }
  }
  return out;
}

async function main() {
  await aDb.connect(); await wDb.connect();
  aDb.on("error", (e) => console.error("ARAF DB connection error:", e.message));
  wDb.on("error", (e) => console.error("WakeelBoost DB connection error:", e.message));
  const lock = await aDb.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext('wakeelboost-reconcile')) AS ok");
  if (!lock.rows[0]?.ok) {
    console.log("Another WakeelBoost reconciliation is already running; skipping this run.");
    return;
  }
  const envLabel = (file: string, missing: string) => `${file} (${existsSync(path.resolve(process.cwd(), file)) ? "file" : missing})`;
  console.log(`Source ARAF: ${envLabel(ARAF_ENV, "process env")} | Target WakeelBoost: ${envLabel(WB_ENV, "WB_* env")} | Mode: ${APPLY ? "APPLY" : "DRY RUN (rollback)"}${SKIP_DOCS ? " | skip docs" : ""}`);
  console.log(`Key fingerprints: ARAF field ${keyFp(aFieldKey)} | WB field ${keyFp(wFieldKey)} | WB previous [${wPrevFieldKeys.map(keyFp).join(", ") || "none"}]`);
  await loadStaff();

  const aApps = (await aDb.query("SELECT id, ref, stage, status, updated_at, originator FROM applications WHERE workflow='WAKEELBOOST' ORDER BY created_at")).rows;
  const wApps = (await wDb.query("SELECT id, ref, stage, status, updated_at FROM applications ORDER BY created_at")).rows;
  const aById = new Map(aApps.map((r) => [r.id, r]));
  const wById = new Map(wApps.map((r) => [r.id, r]));
  const aOnly = aApps.filter((r) => !wById.has(r.id));
  const wOnly = wApps.filter((r) => !aById.has(r.id));
  const shared = aApps.filter((r) => wById.has(r.id));
  console.log(`ARAF WB ${aApps.length} | WB ${wApps.length} | shared ${shared.length} | ARAF-only ${aOnly.length} | WB-only ${wOnly.length}`);

  // Copy WakeelBoost-only cases (and their missing documents) into ARAF. The merge script is the
  // single implementation for this direction; run it with the same env files and apply mode.
  if (wOnly.length > 0) {
    console.log(`Delegating ${wOnly.length} WakeelBoost-only case(s) to scripts/migrate-wakeelboost.ts --incremental...`);
    const args = [path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs"), path.resolve(process.cwd(), "scripts/migrate-wakeelboost.ts"), "--incremental"];
    if (APPLY) args.push("--apply");
    if (SKIP_DOCS) args.push("--skip-docs");
    const res = spawnSync(process.execPath, args, {
      stdio: "inherit",
      env: { ...process.env, ARAF_ENV_FILE: ARAF_ENV, WB_ENV_FILE: WB_ENV },
    });
    if (res.error) throw res.error;
    if (res.status !== 0) throw new Error(`WakeelBoost -> ARAF migration failed (exit ${res.status ?? "unknown"})`);
  }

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
  for (const tag of ["a", "w"] as const) {
    const set = new Set<string>();
    for (const [staffId, list] of activeRolesByStaff[tag]) for (const r of list) set.add(staffId + ":" + r.role);
    (globalThis as any).__roleCache.set(tag, set);
  }
  await loadCustomers();
  await preloadSource("a", [...aToWNew, ...aToWShared]);
  await preloadSource("w", wToAShared);
  await preloadTarget("w", [...aToWNew, ...aToWShared]);
  await preloadTarget("a", wToAShared);
  console.log(`Preloaded ${aToWNew.length + aToWShared.length} ARAF cases and ${wToAShared.length} WakeelBoost updates.`);
  if (APPLY) {
    await aDb.query("BEGIN"); await wDb.query("BEGIN");
    try {
      const log: string[] = [];
      let done = 0;
      const totalApps = aToWNew.length + aToWShared.length + wToAShared.length;
      const tick = (label: string) => {
        done++;
        if (done % 25 === 0 || done === totalApps) console.log(`progress ${done}/${totalApps} (${label})`);
      };
      const batchW = emptyBatch();
      const batchA = emptyBatch();
      for (const id of aToWNew) {
        const r = await syncApp("a", id, { isNew: true }, batchW);
        log.push(`A->W new ${aById.get(id)?.ref}: ${JSON.stringify(r.inserted)}`);
        tick(`A->W new ${aById.get(id)?.ref}`);
      }
      console.log(`A->W new prepared`);
      for (const id of aToWShared) {
        const r = await syncApp("a", id, { isNew: false }, batchW);
        if (Object.keys(r.inserted).length) log.push(`A->W shared ${aById.get(id)?.ref}: ${JSON.stringify(r.inserted)}`);
        tick(`A->W shared ${aById.get(id)?.ref}`);
      }
      const wSummary = await flushBatch("w", batchW);
      log.push(`A->W writes: ${JSON.stringify(wSummary)}`);
      console.log(`A->W flush done; W->A shared ${wToAShared.length}`);
      for (const id of wToAShared) {
        try {
          const r = await syncApp("w", id, { isNew: false }, batchA);
          if (Object.keys(r.inserted).length) log.push(`W->A shared ${wById.get(id)?.ref}: ${JSON.stringify(r.inserted)}`);
          tick(`W->A shared ${wById.get(id)?.ref}`);
        } catch (e) {
          throw new Error(`W->A shared ${wById.get(id)?.ref ?? id} (${id}) failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      const aSummary = await flushBatch("a", batchA);
      log.push(`W->A writes: ${JSON.stringify(aSummary)}`);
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
      let done = 0;
      const totalApps = aToWNew.length + aToWShared.length + wToAShared.length;
      const tick = () => { done++; if (done % 25 === 0 || done === totalApps) console.log(`progress ${done}/${totalApps}`); };
      const batchW = emptyBatch();
      const batchA = emptyBatch();
      for (const id of aToWNew) { const r = await syncApp("a", id, { isNew: true }, batchW); if (Object.keys(r.inserted).length) count++; tick(); }
      for (const id of aToWShared) { await syncApp("a", id, { isNew: false }, batchW); tick(); }
      const wSummary = await flushBatch("w", batchW);
      console.log(`Dry run A->W writes (rolled back): ${JSON.stringify(wSummary)}`);
      for (const id of wToAShared) { await syncApp("w", id, { isNew: false }, batchA); tick(); }
      const aSummary = await flushBatch("a", batchA);
      console.log(`Dry run W->A writes (rolled back): ${JSON.stringify(aSummary)}`);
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
}
main()
  .catch((e) => { console.error("\nRECONCILIATION FAILED:", e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(async () => {
    await aDb.end().catch(() => undefined);
    await wDb.end().catch(() => undefined);
  });
