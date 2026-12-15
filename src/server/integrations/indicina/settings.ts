/**
 * Indicina connection settings: client ID, client secret, API base URL and the Spool application ID.
 *
 * Entered by a Super Admin on Administration → Indicina (stored in integration_credentials, the secret encrypted and
 * write-only). Environment variables (INDICINA_CLIENT_ID, …) remain a fallback. Only Indicina addresses are accepted,
 * so the credentials can never be sent anywhere else.
 */
import { createHash } from "node:crypto";
import { db, withTx, type Db } from "../../db";
import type { Ctx } from "../../context";
import { config } from "../../config";
import { audit } from "../../audit";
import { decryptField, encryptField } from "../../crypto";
import { forbidden, invalid } from "../../errors";
import { holdsRole } from "../../domain/access";

export interface IndicinaConnection {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
  spoolApplicationId: string;
  origin: "SAVED" | "ENVIRONMENT";
  /** Changes whenever the credentials change (the cached access token is dropped). */
  fingerprint: string;
}

const HOSTS = /^([a-z0-9-]+\.)*indicina\.co$/;
const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;

export function normaliseIndicinaUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function checkUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "Enter the full API base URL, starting with https://";
  }
  if (u.protocol !== "https:") return "The API base URL must start with https://";
  if (!HOSTS.test(u.hostname)) return "The API base URL must be an Indicina address (…indicina.co).";
  return null;
}

let cache: { at: number; value: IndicinaConnection | null } | null = null;
const CACHE_MS = 30_000;
export function forgetIndicinaConnection() {
  cache = null;
}

/** The connection in force: saved settings first, then environment variables; null when not configured. */
export async function indicinaConnection(q: Db = db): Promise<IndicinaConnection | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const row = (
    await q
      .query<{ client_id: string; client_secret_enc: string; base_url: string; app_ref: string | null }>(
        "SELECT client_id, client_secret_enc, base_url, app_ref FROM integration_credentials WHERE provider = 'INDICINA'",
      )
      .catch(() => ({ rows: [] as never[] }))
  ).rows[0];
  const c = config.indicina;
  let value: IndicinaConnection | null = null;
  if (row && row.app_ref) {
    value = { clientId: row.client_id, clientSecret: decryptField(row.client_secret_enc), baseUrl: row.base_url, spoolApplicationId: row.app_ref, origin: "SAVED", fingerprint: "" };
  } else if (c.clientId && c.clientSecret && c.spoolApplicationId) {
    value = { clientId: c.clientId, clientSecret: c.clientSecret, baseUrl: normaliseIndicinaUrl(c.baseUrl), spoolApplicationId: c.spoolApplicationId, origin: "ENVIRONMENT", fingerprint: "" };
  }
  if (value) value.fingerprint = createHash("sha256").update(`${value.clientId}\n${value.clientSecret}\n${value.baseUrl}`).digest("hex");
  cache = { at: Date.now(), value };
  return value;
}

async function requireSuperAdmin(ctx: Ctx) {
  const actor = ctx.actor;
  if (!actor || !(await holdsRole(db, actor.staffId, "SUPER_ADMIN"))) throw forbidden("Only a Super Admin can manage the Indicina connection.");
  return actor.staffId;
}

export interface IndicinaSaveInput {
  clientId: string;
  /** Blank keeps the saved secret. */
  clientSecret: string;
  baseUrl: string;
  spoolApplicationId: string;
  reason: string;
}

export async function saveIndicinaCredentials(ctx: Ctx, i: IndicinaSaveInput) {
  const staffId = await requireSuperAdmin(ctx);
  const errors: Record<string, string> = {};
  const clientId = (i.clientId ?? "").trim();
  const secret = (i.clientSecret ?? "").trim();
  const baseUrl = normaliseIndicinaUrl(i.baseUrl || config.indicina.baseUrl);
  const appId = (i.spoolApplicationId ?? "").trim();
  const reason = (i.reason ?? "").trim();
  if (!clientId || clientId.length > 200 || /\s/.test(clientId)) errors.clientId = "Enter the Client ID exactly as shown on the Decide dashboard (no spaces).";
  if (secret && (secret.length > 500 || /\s/.test(secret))) errors.clientSecret = "The client secret cannot contain spaces.";
  const b = checkUrl(baseUrl);
  if (b) errors.baseUrl = b;
  if (!UUIDISH.test(appId)) errors.spoolApplicationId = "Enter the Spool application ID from the Decide dashboard.";
  if (reason.length < 5) errors.reason = "Give a short reason (e.g. sandbox credentials issued by Indicina).";
  const existing = (
    await db.query<{ client_secret_enc: string; client_id: string; base_url: string; app_ref: string | null }>(
      "SELECT client_secret_enc, client_id, base_url, app_ref FROM integration_credentials WHERE provider = 'INDICINA'",
    )
  ).rows[0];
  if (!secret && !existing) errors.clientSecret = "Enter the Client Secret.";
  if (Object.keys(errors).length) throw invalid("Check the Indicina connection details.", errors);
  await withTx(async (tx) => {
    await tx.query(
      `INSERT INTO integration_credentials (provider, client_id, client_secret_enc, base_url, auth_url, app_ref, updated_by, updated_at, last_test_at, last_test_ok, last_test_message)
       VALUES ('INDICINA',$1,$2,$3,$3,$4,$5,$6,NULL,NULL,NULL)
       ON CONFLICT (provider) DO UPDATE SET client_id = EXCLUDED.client_id, client_secret_enc = EXCLUDED.client_secret_enc, base_url = EXCLUDED.base_url,
         auth_url = EXCLUDED.auth_url, app_ref = EXCLUDED.app_ref, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at,
         last_test_at = NULL, last_test_ok = NULL, last_test_message = NULL`,
      [clientId, secret ? encryptField(secret) : existing!.client_secret_enc, baseUrl, appId, staffId, ctx.now],
    );
    await audit(tx, ctx, {
      action: "INDICINA_CREDENTIALS_SAVED",
      actorRole: "SUPER_ADMIN",
      reason,
      details: {
        clientId,
        credentialsRotated: !!secret,
        baseUrl,
        spoolApplicationId: appId,
        changed: existing ? { clientId: existing.client_id !== clientId, baseUrl: existing.base_url !== baseUrl, spoolApplicationId: existing.app_ref !== appId } : "first save",
      },
    });
  });
  forgetIndicinaConnection();
}

/** Screen view: never includes the secret. */
export async function indicinaSettingsView(q: Db = db) {
  const row = (
    await q.query<{ client_id: string; base_url: string; app_ref: string | null; updated_at: Date; updated_by_name: string | null; last_test_at: Date | null; last_test_ok: boolean | null; last_test_message: string | null }>(
      `SELECT c.client_id, c.base_url, c.app_ref, c.updated_at, s.full_name AS updated_by_name, c.last_test_at, c.last_test_ok, c.last_test_message
         FROM integration_credentials c LEFT JOIN staff s ON s.id = c.updated_by WHERE c.provider = 'INDICINA'`,
    )
  ).rows[0];
  const c = config.indicina;
  return {
    saved: row ?? null,
    environmentHasCredentials: !!(c.clientId && c.clientSecret && c.spoolApplicationId),
    defaults: { baseUrl: normaliseIndicinaUrl(c.baseUrl) },
    enabled: c.enabled,
    mode: c.mode,
  };
}

/** Record the outcome of a sign-in test (no check is run, nothing is billed). */
export async function recordIndicinaSignInTest(ctx: Ctx, ok: boolean, message: string) {
  await requireSuperAdmin(ctx);
  await withTx(async (tx) => {
    await tx.query("UPDATE integration_credentials SET last_test_at = $1, last_test_ok = $2, last_test_message = $3 WHERE provider = 'INDICINA'", [ctx.now, ok, message.slice(0, 300)]);
    await audit(tx, ctx, { action: "INDICINA_SIGN_IN_TESTED", actorRole: "SUPER_ADMIN", outcome: ok ? "SUCCESS" : "FAILURE", details: { ok, message: message.slice(0, 300) } });
  });
}
