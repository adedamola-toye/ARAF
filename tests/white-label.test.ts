/**
 * White label: staff never see a vendor's name. Statement analysis is "ARAF Statement Analysis", the bureau search is
 * the "ARAF bureau search" and the credit score check is the "ARAF credit check". Vendor names stay in code and on the
 * Super Admin's integration settings only.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..");
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

/** Super Admin integration settings and monitoring, and the vendor clients' own sign-in messages, may name the vendor. */
const ALLOWED = [
  /^src\/app\/\(app\)\/admin\/(periculum|configuration|feature-controls|automation)\//,
  /^src\/server\/integrations\/periculum\/(settings|fixtures)\.ts$/,
  /^src\/server\/autopilot\/monitoring\.ts$/,
];
/** Vendor names inside text people read: a string, template or JSX text. Comments and identifiers are ignored. */
const VISIBLE = /(["'`>])[^"'`<\n]*\b(Periculum|SeedFi|Seed Score|Indicina)\b[^"'`<\n]*/;
const SIGN_IN_ONLY = /Signed in\. Periculum|Periculum recognised the Client ID|Periculum did not recognise the Client ID|PERICULUM_(CREDENTIALS_SAVED|SIGN_IN_TESTED|WEBHOOK_SIGNATURE_MISMATCH)|console\.(error|warn|log)\(/;

describe("white label", () => {
  it("no vendor name appears in text staff can see", () => {
    const hits: string[] = [];
    for (const p of files(join(ROOT, "src"))) {
      const path = relative(ROOT, p).replace(/\\/g, "/");
      if (ALLOWED.some((r) => r.test(path))) continue;
      readFileSync(p, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const t = line.trim();
          if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*")) return;
          if (VISIBLE.test(line) && !SIGN_IN_ONLY.test(line) && !/import |from "|setPericulum|IntegrationUnavailable\("SeedFi"/.test(line)) hits.push(`${path}:${i + 1}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
