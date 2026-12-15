/**
 * Indicina Spool API client (server-side only), built from developers.indicina.co (Decide → Spool → Spool API):
 *
 *   Token     POST {base}/api/v3/client/api/login                                   {client_id, client_secret} → data.token
 *   Session   POST {base}/applications/{appId}/spool-sessions                       {customerIdentifier, metadata, requestReference}
 *   Checks    POST {base}/applications/{appId}/spool-sessions/{sessionId}/identity/cac-premium   {rcNumber}
 *             POST …/identity/tin-rc {rcNumber} · POST …/bvn/identity {bvn} · POST …/credit-bureau {bvn}
 *   Results   GET  {base}/applications/{appId}/spool-sessions/{sessionId}/results
 *
 * Every POST carries an Idempotency-Key (mandatory per the documentation). ARAF stores the key with the check and
 * reuses it on every retry, so a retry within 24 hours replays Indicina's original answer instead of running (or
 * billing) the check again. Outcomes follow the documented error table:
 *   SUCCESS · RETRY (409, 424, 429, 502, 503, timeout, network) · REJECTED (400, 402, 404, 422) · FAILED (500, other).
 * Every call is recorded in indicina_api_calls (operation, status, outcome, duration; never personal data).
 *
 * The network layer can be replaced (`setIndicinaFetchForTests`, or INDICINA_MODE=fixture for labelled test data);
 * results obtained that way are stored as source FIXTURE.
 */
import { db } from "../../db";
import { config } from "../../config";
import { indicinaFixtureFetch } from "./fixtures";
import { forgetIndicinaConnection, indicinaConnection, type IndicinaConnection } from "./settings";

export type IndicinaSource = "INDICINA" | "FIXTURE";
export type IndicinaOutcome = "SUCCESS" | "RETRY" | "REJECTED" | "FAILED";
export type IndicinaResult<T> = { ok: true; data: T; status: number } | { ok: false; outcome: Exclude<IndicinaOutcome, "SUCCESS">; status: number | null; message: string; category: string };

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
let testFetch: FetchLike | null = null;
/** Tests: replace the network. The source is then FIXTURE. */
export function setIndicinaFetchForTests(f: FetchLike | null) {
  testFetch = f;
  token = null;
  forgetIndicinaConnection();
}

export function indicinaSource(): IndicinaSource {
  return testFetch || config.indicina.mode === "fixture" ? "FIXTURE" : "INDICINA";
}

function transport(): FetchLike {
  if (testFetch) return testFetch;
  if (config.indicina.mode === "fixture") {
    if (process.env.NODE_ENV === "production") throw new Error("INDICINA_MODE=fixture is not allowed in production.");
    return indicinaFixtureFetch;
  }
  return (url, init) => fetch(url, init);
}

async function connection(): Promise<IndicinaConnection | null> {
  const saved = await indicinaConnection();
  if (saved) return saved;
  if (testFetch || config.indicina.mode === "fixture") {
    return { clientId: "fixture-client", clientSecret: "fixture-secret", baseUrl: config.indicina.baseUrl, spoolApplicationId: "fixture-spool-app", origin: "ENVIRONMENT", fingerprint: "fixture" };
  }
  return null;
}

/** Whether the checks can run at all (and why not). */
export async function indicinaReadiness(): Promise<{ ready: boolean; problem: string | null }> {
  const c = config.indicina;
  if (!c.enabled) return { ready: false, problem: "Indicina checks are not enabled. They stay off until credentials, testing and the bank's approvals are in place." };
  if (c.mode === "fixture" && process.env.NODE_ENV === "production") return { ready: false, problem: "Test data mode is not allowed in production." };
  if (!(await connection())) return { ready: false, problem: "Indicina credentials are not configured. A Super Admin enters them in Administration → Indicina." };
  return { ready: true, problem: null };
}

// ------------------------------------------------------------------ token

let token: { value: string; expiresAt: number; fingerprint: string } | null = null;
const REFRESH_MARGIN_MS = 5 * 60_000;

/** The token's own expiry (JWT `exp`) when readable; otherwise 50 minutes (the documented sample lasts an hour). */
function tokenExpiry(t: string, now: number): number {
  try {
    const p = JSON.parse(Buffer.from(t.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: number };
    if (typeof p.exp === "number" && p.exp * 1000 > now) return p.exp * 1000;
  } catch {
    /* not a JWT: fall back */
  }
  return now + 50 * 60_000;
}

interface Ids {
  applicationId?: string | null;
  checkId?: string | null;
}

async function accessToken(ids: Ids, force = false): Promise<IndicinaResult<string>> {
  const now = Date.now();
  const c = await connection();
  if (!c) return { ok: false, outcome: "FAILED", status: null, message: "The business checks service is not configured.", category: "NOT_CONFIGURED" };
  if (!force && token && token.fingerprint === c.fingerprint && token.expiresAt - REFRESH_MARGIN_MS > now) return { ok: true, data: token.value, status: 200 };
  const r = await send(ids, "TOKEN", `${c.baseUrl}/api/v3/client/api/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: c.clientId, client_secret: c.clientSecret }) }, false);
  if (!r.ok) return r;
  const t = (r.data as { data?: { token?: unknown } } | null)?.data?.token;
  if (typeof t !== "string" || !t) return invalidResponse(ids, "TOKEN");
  token = { value: t, expiresAt: tokenExpiry(t, now), fingerprint: c.fingerprint };
  return { ok: true, data: t, status: r.status };
}

// ------------------------------------------------------------------ transport with classification and usage log

async function logCall(ids: Ids, operation: string, status: number | null, outcome: IndicinaOutcome, started: number, category: string | null, billable: boolean) {
  await db
    .query(
      `INSERT INTO indicina_api_calls (application_id, check_id, operation, http_status, outcome, billable, source, duration_ms, error_category, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
      [ids.applicationId ?? null, ids.checkId ?? null, operation, status, outcome, billable, indicinaSource(), Date.now() - started, category],
    )
    .catch((e) => console.error("[indicina] could not record usage", (e as Error).message));
}

async function invalidResponse(ids: Ids, operation: string): Promise<IndicinaResult<never>> {
  await logCall(ids, `${operation}_VALIDATION`, null, "FAILED", Date.now(), "INVALID_RESPONSE", false);
  return { ok: false, outcome: "FAILED", status: null, message: "The business checks service returned a response ARAF could not read.", category: "INVALID_RESPONSE" };
}

function vendorMessage(body: unknown): string | null {
  if (body && typeof body === "object") {
    const m = (body as Record<string, unknown>).message;
    if (typeof m === "string" && m) return m.slice(0, 300);
    if (Array.isArray(m) && m.length) return m.map(String).join("; ").slice(0, 300);
  }
  return null;
}

/** The documented error table, mapped to what ARAF does next. */
export function classifyIndicina(status: number): { outcome: Exclude<IndicinaOutcome, "SUCCESS">; category: string } {
  switch (status) {
    case 400:
      return { outcome: "REJECTED", category: "INVALID_INPUT" };
    case 401:
      return { outcome: "REJECTED", category: "UNAUTHORISED" };
    case 402:
      return { outcome: "REJECTED", category: "INSUFFICIENT_BALANCE" };
    case 404:
      return { outcome: "REJECTED", category: "SESSION_NOT_FOUND" };
    case 409:
      return { outcome: "RETRY", category: "IN_PROGRESS" };
    case 422:
      return { outcome: "REJECTED", category: "RECORD_NOT_FOUND" };
    case 424:
      return { outcome: "RETRY", category: "ALL_BUREAUS_FAILED" };
    case 429:
      return { outcome: "RETRY", category: "RATE_LIMITED" };
    case 502:
    case 503:
      return { outcome: "RETRY", category: "PROVIDER_UNAVAILABLE" };
    default:
      return { outcome: "FAILED", category: "PLATFORM_ERROR" };
  }
}

async function send(ids: Ids, operation: string, url: string, init: RequestInit, billable: boolean): Promise<IndicinaResult<unknown>> {
  const started = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), config.indicina.timeoutMs);
  let res: Response;
  try {
    res = await transport()(url, { ...init, signal: ctl.signal });
  } catch (e) {
    clearTimeout(timer);
    const timedOut = (e as Error).name === "AbortError";
    const category = timedOut ? "TIMEOUT" : "NETWORK";
    // Safe to retry: the same Idempotency-Key replays the original answer instead of running the check again.
    await logCall(ids, operation, null, "RETRY", started, category, billable);
    return { ok: false, outcome: "RETRY", status: null, message: timedOut ? "The business checks service did not respond in time." : "The business checks service could not be reached.", category };
  }
  clearTimeout(timer);
  const text = await res.text().catch(() => "");
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (res.ok) {
    await logCall(ids, operation, res.status, "SUCCESS", started, null, billable);
    return { ok: true, data: body, status: res.status };
  }
  const { outcome, category } = classifyIndicina(res.status);
  await logCall(ids, operation, res.status, outcome, started, category, billable && outcome !== "REJECTED");
  return { ok: false, outcome, status: res.status, message: vendorMessage(body) ?? `The business checks service returned HTTP ${res.status}.`, category };
}

/** Authenticated call; a 401 refreshes the token once. */
async function api(ids: Ids, operation: string, path: string, init: RequestInit, billable = false): Promise<IndicinaResult<unknown>> {
  const t = await accessToken(ids);
  if (!t.ok) return t;
  const url = `${(await connection())!.baseUrl}${path}`;
  const withAuth = (tok: string): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${tok}` } });
  let r = await send(ids, operation, url, withAuth(t.data), billable);
  if (!r.ok && r.status === 401) {
    const t2 = await accessToken(ids, true);
    if (!t2.ok) return t2;
    r = await send(ids, operation, url, withAuth(t2.data), billable);
  }
  return r;
}

const post = (body: unknown, key: string): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify(body) });
const spool = async () => `/applications/${encodeURIComponent((await connection())!.spoolApplicationId)}/spool-sessions`;

// ------------------------------------------------------------------ documented operations

/** Start a Spool session for one subject (the business, the proprietor or a director). */
export async function startSession(ids: Ids, p: { customerIdentifier: string; requestReference: string; metadata: Record<string, unknown> }, key: string): Promise<IndicinaResult<{ sessionId: string }>> {
  const r = await api(ids, "SESSION", await spool(), post(p, key));
  if (!r.ok) return r;
  const sessionId = (r.data as { data?: { sessionId?: unknown } } | null)?.data?.sessionId;
  return typeof sessionId === "string" && sessionId ? { ok: true, data: { sessionId }, status: r.status } : invalidResponse(ids, "SESSION");
}

export type CheckPath = "/identity/cac-premium" | "/identity/tin-rc" | "/bvn/identity" | "/credit-bureau";
export interface FlowResponse {
  flow?: string;
  status?: string;
  consentId?: string;
  data?: unknown;
  sources?: { source?: string; status?: string; message?: string; errorMessage?: string }[];
  [k: string]: unknown;
}

/** Run one check in a session. The response's `data` envelope is returned as documented. */
export async function runCheck(ids: Ids, sessionId: string, path: CheckPath, body: Record<string, unknown>, key: string): Promise<IndicinaResult<FlowResponse>> {
  const r = await api(ids, `CHECK${path.replace(/[/-]/g, "_").toUpperCase()}`, `${await spool()}/${encodeURIComponent(sessionId)}${path}`, post(body, key), true);
  if (!r.ok) return r;
  const d = (r.data as { data?: unknown } | null)?.data;
  return d && typeof d === "object" ? { ok: true, data: d as FlowResponse, status: r.status } : invalidResponse(ids, "CHECK");
}

export interface SessionResults {
  status?: string;
  creditBureaus?: { source?: string; status?: string; errorMessage?: string; report?: Record<string, unknown> | null }[] | null;
  [k: string]: unknown;
}

/** Aggregated results of a session (credit bureau reports live here). */
export async function sessionResults(ids: Ids, sessionId: string): Promise<IndicinaResult<SessionResults>> {
  const r = await api(ids, "RESULTS", `${await spool()}/${encodeURIComponent(sessionId)}/results`, { method: "GET" });
  if (!r.ok) return r;
  const d = (r.data as { data?: unknown } | null)?.data;
  return d && typeof d === "object" ? { ok: true, data: d as SessionResults, status: r.status } : invalidResponse(ids, "RESULTS");
}

/** Sign-in check only (no check is run, nothing is billed). */
export async function checkIndicinaSignIn(): Promise<IndicinaResult<{ expiresInSeconds: number }>> {
  const r = await accessToken({}, true);
  if (!r.ok) return r;
  return { ok: true, data: { expiresInSeconds: Math.round(((token?.expiresAt ?? Date.now()) - Date.now()) / 1000) }, status: r.status };
}

export function explainIndicinaSignIn(r: IndicinaResult<{ expiresInSeconds: number }>): { ok: boolean; message: string } {
  if (r.ok) return { ok: true, message: `Signed in. Indicina issued an access token valid for about ${Math.max(1, Math.round(r.data.expiresInSeconds / 60))} minute(s). No check was run.` };
  if (r.category === "NOT_CONFIGURED") return { ok: false, message: "No credentials are saved yet." };
  if (r.status === 400 || r.status === 401) return { ok: false, message: `Indicina did not accept the Client ID and Secret: ${r.message}` };
  return { ok: false, message: `Sign-in failed: ${r.message}` };
}
