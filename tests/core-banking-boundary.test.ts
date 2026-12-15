/**
 * ARAF MUST NOT CONNECT TO CORE BANKING (ARAF 2.0, section 19). These checks fail the build if a Core Banking
 * client, an unreviewed outbound network call, or an automatic payment/repayment source appears.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { db } from "@/server/db";
import { cbsStatus } from "@/server/integrations/cbs";

const ROOT = join(__dirname, "..");
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}
const src = files(join(ROOT, "src")).map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf8") }));

// The only server modules allowed to make outbound network calls, each reviewed: SeedFi and Paystack (AltPhones
// integrations), Periculum statement analysis, and email delivery. None of them is Core Banking.
// Indicina: identity, CAC/TIN and credit bureau checks only (no Core Banking, no money movement); addresses limited to *.indicina.co.
const OUTBOUND_ALLOWLIST = ["src/server/altphones/integrations.ts", "src/server/integrations/indicina/client.ts", "src/server/integrations/periculum/client.ts", "src/server/notify/transport.ts"];

describe("Core Banking boundary", () => {
  it("no Core Banking client, adapter or vendor SDK exists in the code or dependencies", () => {
    const vendor = /\b(finacle|temenos|flexcube|bankone|t24client|t24-api|coreBankingAdapter|CoreBankingAdapter|postToCoreBanking|bookInCoreBanking)\b/i;
    const hits = src.filter((f) => vendor.test(f.text)).map((f) => f.path);
    expect(hits).toEqual([]);
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => /finacle|temenos|flexcube|bankone|t24|core-?bank/i.test(d))).toEqual([]);
  });

  it("only reviewed server modules make outbound network calls", () => {
    const outbound = /\bfetch\(|\bhttps?\.request\(|\baxios\b|from ["']undici["']|new WebSocket\(/;
    const server = src.filter((f) => f.path.startsWith("src/server/") && outbound.test(f.text)).map((f) => f.path).sort();
    expect(server).toEqual([...OUTBOUND_ALLOWLIST].sort());
  });

  it("only the AI document reader's model module talks to an AI provider, and only to read documents", () => {
    const sdk = /from ["']@anthropic-ai\/sdk|require\(["']@anthropic-ai\/sdk/;
    expect(src.filter((f) => sdk.test(f.text)).map((f) => f.path)).toEqual(["src/server/ai/document-reader-model.ts"]);
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(Object.keys(pkg.dependencies).filter((d) => /openai|langchain|google\/generative|cohere|mistral/i.test(d))).toEqual([]);
  });

  it("payments and repayments can only be recorded manually with evidence, never by an integration", () => {
    const ops = readFileSync(join(ROOT, "src/server/domain/retail-ops.ts"), "utf8");
    expect(ops).not.toMatch(/source: "MANUAL_EVIDENCE" \| "INTEGRATION"/);
    const callers = src.filter((f) => /record(PaymentEvent|Repayment)\([^)]*"INTEGRATION"/.test(f.text)).map((f) => f.path);
    expect(callers).toEqual([]);
  });

  it("the Core Banking status is always 'not connected', whatever is stored", async () => {
    await db.query("INSERT INTO integration_status (code, name, status) VALUES ('CBS','Core banking system','CONNECTED') ON CONFLICT (code) DO UPDATE SET status = 'CONNECTED'").catch(() => undefined);
    expect((await cbsStatus(db)).status).toBe("NOT_CONNECTED");
  });
});
