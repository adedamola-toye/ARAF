/**
 * LABELLED TEST DATA — not Indicina results.
 *
 * An in-memory stand-in for the documented Spool endpoints (login, session, cac-premium, tin-rc, bvn/identity,
 * credit-bureau, results), used by tests and by INDICINA_MODE=fixture in development. Envelopes, status codes and the
 * Idempotency-Key replay follow the documentation so the real client and pipeline run unchanged. Every payload carries
 * `_fixture` and is stored with source FIXTURE, so it is never presented as an Indicina result.
 *
 * The CAC and TIN report bodies are NOT documented by Indicina ("provider report"); the field names used here are
 * placeholders for testing and must be confirmed against Indicina's sandbox before go-live.
 *
 * Test inputs decide the outcome:
 *   RC number ending 000 → not found at CAC (422) · 111 → company inactive · 222 → different company name
 *            ending 333 → TIN differs from the one captured
 *   BVN ending 00 → not found (422) · 99 → watch-listed · 88 → OTP required (customer action) · 77 → different name
 *            ending 55 → two accounts in bad standing · 66 → no record at the bureau
 */
const FIXTURE_LABEL = "ARAF test data - not an Indicina result";

interface Session {
  metadata: Record<string, unknown>;
}
const sessions = new Map<string, Session>();
const replays = new Map<string, { status: number; body: unknown }>();
let seq = 0;

/** Tests: start from a clean slate. */
export function resetIndicinaFixtures() {
  sessions.clear();
  replays.clear();
  seq = 0;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const err = (status: number, message: string, error: string) => json(status, { statusCode: status, message, error });
const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function indicinaFixtureFetch(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  const method = (init.method ?? "GET").toUpperCase();
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const headers = (init.headers ?? {}) as Record<string, string>;
  if (method === "POST" && u.pathname === "/api/v3/client/api/login") {
    if (!body.client_id || !body.client_secret) return err(400, "client_id and client_secret are required", "Bad Request");
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const tok = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify({ exp, _fixture: FIXTURE_LABEL })).toString("base64url")}.fixture`;
    return json(200, { status: "success", data: { token: tok } });
  }
  if (!headers.Authorization?.startsWith("Bearer ")) return err(401, "Unauthorized", "Unauthorized");
  const m = u.pathname.match(/^\/applications\/[^/]+\/spool-sessions(?:\/([^/]+)(\/.*)?)?$/);
  if (!m) return err(404, "Not found", "Not Found");
  const [, sessionId, rest] = m;
  if (method === "POST") {
    const key = headers["Idempotency-Key"];
    if (!key) return err(400, "Idempotency-Key header is required", "Bad Request");
    const replayKey = `${u.pathname}|${key}`;
    const prev = replays.get(replayKey);
    if (prev) return json(prev.status, prev.body);
    const out = handlePost(sessionId, rest, body);
    if (out.status < 500) replays.set(replayKey, out); // a failed request releases its key
    return json(out.status, out.body);
  }
  if (method === "GET" && sessionId && rest === "/results") {
    const s = sessions.get(sessionId);
    if (!s) return err(404, "Session not found", "Not Found");
    const bvn = str(s.metadata._bvn);
    const report = bvn.endsWith("66") ? { noHit: true, numberOfAccountsInBadStanding: 0 } : { noHit: false, numberOfAccountsInBadStanding: bvn.endsWith("55") ? 2 : 0 };
    return json(200, {
      statusCode: 200,
      data: { sessionId, status: "completed", _fixture: FIXTURE_LABEL, creditBureaus: s.metadata._bureau ? [{ source: "first_central", status: "completed", report }, { source: "crc", status: "completed", report }] : null },
      message: "spool session results fetched successfully",
    });
  }
  return err(404, "Not found", "Not Found");
}

function handlePost(sessionId: string | undefined, rest: string | undefined, body: Record<string, unknown>): { status: number; body: unknown } {
  const ok = (data: unknown, message = "ok") => ({ status: 200, body: { statusCode: 200, message, data } });
  const fail = (status: number, message: string, error: string) => ({ status, body: { statusCode: status, message, error } });
  if (!sessionId) {
    const id = `SPL-FIXTURE-${String(++seq).padStart(6, "0")}`;
    sessions.set(id, { metadata: { ...((body.metadata as Record<string, unknown>) ?? {}) } });
    return ok({ sessionId: id, status: "pending", customerIdentifier: body.customerIdentifier, _fixture: FIXTURE_LABEL }, "spool session initialized successfully");
  }
  const s = sessions.get(sessionId);
  if (!s) return fail(404, "Session not found", "Not Found");
  const md = s.metadata;
  const base = { sessionId, consentId: `fixture-consent-${seq}`, _fixture: FIXTURE_LABEL };
  if (rest === "/identity/cac-premium") {
    const rc = str(body.rcNumber);
    if (!rc) return fail(400, "rcNumber is required", "Bad Request");
    if (rc.endsWith("000")) return fail(422, "Record not found", "Unprocessable Entity");
    const name = rc.endsWith("222") ? "UNRELATED HOLDINGS LIMITED" : str(md.businessName).toUpperCase();
    const directors = (Array.isArray(md.directors) ? md.directors : []).map((d) => ({ name: String(d).toUpperCase() }));
    return ok({ ...base, flow: "identity_cac_premium", status: "completed", data: { _fixture: FIXTURE_LABEL, companyName: name, rcNumber: rc, status: rc.endsWith("111") ? "INACTIVE" : "ACTIVE", registrationDate: "2019-03-14", directors } }, "CAC verified");
  }
  if (rest === "/identity/tin-rc") {
    const rc = str(body.rcNumber);
    if (!rc) return fail(400, "rcNumber is required", "Bad Request");
    if (rc.endsWith("000")) return fail(422, "Record not found", "Unprocessable Entity");
    return ok({ ...base, flow: "identity_tin_rc", status: "completed", data: { _fixture: FIXTURE_LABEL, tin: rc.endsWith("333") ? "99999999-0001" : str(md.tin) || "12345678-0001" } }, "TIN verified");
  }
  if (rest === "/bvn/identity") {
    const bvn = str(body.bvn);
    if (!/^\d{11}$/.test(bvn)) return fail(400, "bvn must be 11 digits", "Bad Request");
    if (bvn.endsWith("00")) return fail(422, "Record not found", "Unprocessable Entity");
    if (bvn.endsWith("88"))
      return ok({ sessionId, flow: "bvn_identity", status: "awaiting_customer_action", verificationMode: "otp", otpSent: false, methods: [{ method: "phone", hint: "Sms with a verification code will be sent to phone 0803****123" }], _fixture: FIXTURE_LABEL }, "BVN identity lookup started");
    const [first, ...others] = (bvn.endsWith("77") ? "CHINEDU OKAFOR" : str(md.subjectName).toUpperCase()).split(/\s+/);
    return ok(
      { ...base, flow: "bvn_identity", status: "completed", data: { first_name: first ?? "", last_name: others.at(-1) ?? "", middle_name: others.slice(0, -1).join(" "), dob: "1985-06-01", bvn, watch_listed: bvn.endsWith("99") } },
      "BVN identity lookup started",
    );
  }
  if (rest === "/credit-bureau") {
    const bvn = str(body.bvn);
    if (!/^\d{11}$/.test(bvn)) return fail(400, "bvn must be 11 digits", "Bad Request");
    md._bvn = bvn;
    md._bureau = true;
    return ok(
      { ...base, flow: "credit_bureau", status: "completed", sources: [{ source: "first_central", status: "completed", message: "First Central report fetched successfully" }, { source: "crc", status: "completed", message: "CRC report fetched successfully" }] },
      "Credit bureau data fetched successfully",
    );
  }
  return fail(404, "Not found", "Not Found");
}
