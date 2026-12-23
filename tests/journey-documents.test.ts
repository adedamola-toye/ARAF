import { describe, expect, it } from "vitest";
import { replacementTarget } from "@/lib/journey/replace";

describe("journey document replacement", () => {
  const files = [
    { id: "good", filename: "statement-1.pdf" },
    { id: "bad", filename: "statement-2.pdf", needsAttention: true },
  ];

  it("defaults to the statement that needs attention so Replace fixes the unreadable file", () => {
    expect(replacementTarget(files, null)).toBe("bad");
  });

  it("falls back to the first file when none needs attention", () => {
    expect(replacementTarget([{ id: "one" }, { id: "two" }], null)).toBe("one");
  });

  it("keeps an explicit choice, including adding another file", () => {
    expect(replacementTarget(files, "good")).toBe("good");
    expect(replacementTarget(files, "")).toBe("");
  });

  it("ignores a stale selection after the file list changes", () => {
    expect(replacementTarget(files, "removed")).toBe("bad");
  });

  it("returns empty when there is nothing to replace", () => {
    expect(replacementTarget([], null)).toBe("");
  });
});
