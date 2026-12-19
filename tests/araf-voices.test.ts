import { describe, expect, it } from "vitest";
import { briefingLine, ITEM_HINT, MODE_HINT, stepLine, VOICES, welcomeLine, type JourneyStep, type StepFacts } from "@/lib/araf-team/voices";

const STEPS: JourneyStep[] = ["customer", "facility", "product", "credit-check", "work", "amount", "vendor", "repayment", "documents", "affordability", "proposal", "origination", "submit"];
const FACTS: StepFacts[] = [
  {},
  { customerName: "Ada Obi", docsLeft: ["Vendor confirmation", "Call memo", "Business photos"], notNeeded: ["Audited accounts"], amountLabel: "₦5m", creditResult: { score: 712, validDays: 30, pass: true }, dsrReady: true },
  { customerName: "Ada Obi", docsLeft: ["Call memo"], creditResult: { score: 540, validDays: 30, pass: false }, dsrReady: false },
  { docsLeft: [] },
  { customerName: "Ade", docsLeft: ["CAC certificate", "Call memo"], notNeeded: ["Audited financial statements (AFS)"] },
];
const all = () => {
  const out: string[] = [];
  for (const v of VOICES) {
    out.push(welcomeLine(v, "Paul"));
    for (const action of [0, 1, 3]) for (const oldestDays of [null, 0, 1, 4]) out.push(briefingLine(v, { action, oldestDays }));
    for (const st of STEPS) for (const f of FACTS) out.push(stepLine(v, st, f));
  }
  return [...out, ...Object.values(ITEM_HINT), ...Object.values(MODE_HINT)];
};
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

describe("ARAF Team voices", () => {
  it("every line is short, finished and free of supplier names, staff names and promised outcomes", () => {
    for (const line of all()) {
      expect(line.length).toBeGreaterThan(5);
      expect(words(line), line).toBeLessThanOrEqual(30);
      expect(line, line).toMatch(/[.!?]$/);
      expect(line, line).not.toMatch(/seedfi|periculum|indicina|remita|anthropic|claude/i);
      expect(line.replace("I'm Paul,", ""), line).not.toMatch(/tomiwa|paul|damilola|oluwadamilola|chioma/i);
      expect(line, line).not.toMatch(/[\u2013\u2014]|\s-\s/); // no dashes as separators
      expect(line, line).not.toMatch(/\b(organiz|recogniz|prioritiz|color|center|favorite|license)/i); // British English
      expect(line, line).not.toMatch(/will be approved|guarantee|definitely|100%/i);
      expect(line, line).not.toMatch(/undefined|null|NaN/);
    }
  });

  it("the voice changes how it is said, never the facts", () => {
    const f: StepFacts = { customerName: "Ada Obi", docsLeft: ["Vendor confirmation", "Call memo", "Business photos"], notNeeded: ["Audited accounts"], amountLabel: "₦5m" };
    const lines = VOICES.map((v) => stepLine(v, "documents", f));
    expect(new Set(lines).size).toBe(4);
    expect(stepLine("PRECISION", "documents", f)).toBe("3 cards left: vendor confirmation, call memo and business photos. Not needed at ₦5m: audited accounts.");
    for (const v of VOICES) expect(stepLine(v, "credit-check", { creditResult: { score: 712, validDays: 30, pass: true } })).toContain("712");
    expect(stepLine("PRECISION", "documents", { docsLeft: ["CAC certificate", "Call memo"] })).toBe("2 cards left: CAC certificate and call memo.");
    for (const v of VOICES) expect(stepLine(v, "credit-check", {})).toMatch(/Customer step/); // nothing entered yet: never says it is filled in
    for (const v of VOICES) expect(briefingLine(v, { action: 2, oldestDays: 3 })).toMatch(/2 /);
    for (const v of VOICES) expect(briefingLine(v, { action: 0, oldestDays: null })).not.toMatch(/\d/);
  });

  it("never tells the person a submission goes anywhere other than their Team Lead, and never says it submits for them", () => {
    for (const v of VOICES) {
      expect(stepLine(v, "submit", { customerName: "Ada Obi" })).not.toMatch(/I('ll| will) submit|submitted for you/i);
      expect(stepLine(v, "submit")).toMatch(/Team Lead|Nothing goes out without you/);
    }
  });
});

describe("personality labels stay behind the scenes", () => {
  it("the staff-facing companion never shows a personality label; only Super Admin pages do", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/components/ArafCompanion.tsx", "utf8");
    expect(src).not.toMatch(/VOICE_LABEL/);
    const { VOICE_LABEL } = await import("@/lib/araf-team/voices");
    for (const label of Object.values(VOICE_LABEL)) expect(src).not.toContain(label);
  });
});
