import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createSubmittedCase, ctxFor, openTaskOf } from "@/server/demo/scenario";
import { createDraft } from "@/server/domain/retail";
import { resetDb, staffId } from "./helpers";
import { briefingDueToday, briefingFor, greeting } from "@/server/domain/araf-briefing";

beforeEach(async () => {
  await resetDb();
});

describe("ARAF Team briefing", () => {
  it("counts only the person's own queue and requests, with no customer details, and says so when nothing is waiting", async () => {
    const rm = await staffId("rm.bola@altbank.ng");
    expect(await briefingFor(db, rm, new Date())).toEqual({ items: [], oldestDays: null });

    const ctx = await ctxFor("rm.bola@altbank.ng");
    await createDraft(ctx, { daoCode: "DAO-1001", branchCode: "0001", initiatorRole: "RM", applicantType: "INDIVIDUAL" });
    const app = await createSubmittedCase({ initiator: "RM", amountKobo: 500_000_000 });
    const reviewer = (await openTaskOf(app)).assignee_id!;

    const mine = await briefingFor(db, rm, new Date());
    expect(mine.items.map((i) => [i.key, i.count, i.href])).toEqual([
      ["drafts", 1, "/requests"],
      ["elsewhere", 1, "/requests"],
    ]);
    expect(mine.items.find((i) => i.key === "elsewhere")?.label).toBe("request with reviewers, nothing needed from you");

    const later = new Date(Date.now() + 3 * 86_400_000);
    const theirs = await briefingFor(db, reviewer, later, { exceptions: 2 });
    expect(theirs.items.map((i) => [i.key, i.count, i.tone])).toEqual([
      ["review", 1, "action"],
      ["exceptions", 2, "action"],
    ]);
    expect(theirs.oldestDays).toBe(3);

    const text = JSON.stringify([mine, theirs]);
    const ref = (await db.query("SELECT ref, customer_name FROM applications WHERE id = $1", [app])).rows[0];
    expect(text).not.toContain(ref.ref);
    if (ref.customer_name) expect(text).not.toContain(ref.customer_name);
  });

  it("opens by itself once per Lagos day and greets by Lagos time", () => {
    const morning = new Date("2026-12-21T07:30:00Z"); // 08:30 Lagos
    expect(briefingDueToday(null, morning)).toBe(true);
    expect(briefingDueToday(new Date("2026-12-21T06:00:00Z"), morning)).toBe(false);
    expect(briefingDueToday(new Date("2026-12-20T22:30:00Z"), morning)).toBe(true); // 23:30 Lagos the day before
    expect(greeting(morning)).toBe("Good morning");
    expect(greeting(new Date("2026-12-21T13:00:00Z"))).toBe("Good afternoon");
    expect(greeting(new Date("2026-12-21T18:00:00Z"))).toBe("Good evening");
  });
});
