import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { ctxFor } from "@/server/demo/scenario";
import { audits, resetDb, staffId } from "./helpers";
import { selectGreeting, situationsFor, type GreetingInput } from "@/server/domain/greetings";
import { greetingUsage, importMessages, listMessages, messageHistory, saveMessage, saveOccasion, setMessageActive } from "@/server/domain/greeting-library";
import { contentProblems, renderGreeting } from "@/lib/araf-team/greeting-template";

beforeEach(async () => {
  await resetDb();
});
const SA = "superadmin@altbank.ng";
// Monday 21 December 2026, 08:30 in Lagos.
const MON_MORNING = new Date("2026-12-21T07:30:00Z");
const base = async (over: Partial<GreetingInput> = {}): Promise<GreetingInput> => ({
  staffId: await staffId("rm.ade@altbank.ng"),
  sessionId: null,
  firstName: "Ade",
  companionName: "Paul",
  voice: "PRECISION",
  role: "RM",
  roleLabel: "Relationship Manager",
  now: MON_MORNING,
  firstLogin: false,
  returned: 0,
  outstanding: 0,
  drafts: 0,
  oldestDays: null,
  ...over,
});
const sid = () => crypto.randomUUID();

describe("Signature Greetings", () => {
  it("templates only render with real values, and the wording rules are enforced", () => {
    expect(renderGreeting("Good {timeOfDay}, {firstName}.", { timeOfDay: "morning", firstName: "Ade" })).toBe("Good morning, Ade.");
    expect(renderGreeting("{returnedCount} returned, {firstName}.", { returnedCount: 0, firstName: "Ade" })).toBeNull();
    expect(renderGreeting("Hello {firstName}.", {})).toBeNull();
    expect(contentProblems("Welcome back — let's go.")).toContain("Use full stops or commas instead of dashes.");
    expect(contentProblems("Welcome back - let's go.")).toContain("Use full stops or commas instead of dashes.");
    expect(contentProblems("Hello {nickname}.")[0]).toMatch(/Unknown placeholder/);
    expect(contentProblems("Welcome back, {firstName}.")).toEqual([]);
  });

  it("follows the approved priority order", async () => {
    const i = await base({ firstLogin: true, returned: 1, outstanding: 2, drafts: 1 });
    const order = situationsFor({ ...i, completed: 3, occasion: { code: "EID", name: "Eid al-Fitr" } }).map((x) => x.category);
    expect(order).toEqual(["FIRST_LOGIN", "OCCASION", "RETURNED", "URGENT", "UNFINISHED", "COMPLETED", "ROLE", "WEEKLY", "TIME", "GENERAL"]);
  });

  it("with an empty library ARAF uses its own wording and never invents work", async () => {
    const g = await selectGreeting(db, await base({ sessionId: sid() }));
    expect(g.messageId).toBeNull();
    expect(g.text).not.toMatch(/\d/);
    expect(g.headline).toBe("Welcome back, Ade.");
    const r = await selectGreeting(db, await base({ sessionId: sid(), returned: 1, outstanding: 2 }));
    expect(r.category).toBe("RETURNED");
    expect(r.text).toMatch(/3 items.*1 returned request/);
  });

  it("picks an approved message for the situation, role and companion, keeps it for the session, and avoids the last ten", async () => {
    const sa = await ctxFor(SA);
    await saveMessage(sa, { code: "WM-R1", category: "RETURNED", content: "Welcome back, {firstName}. {returnedCount} request needs your attention.", active: true }, "Approved collection");
    await saveMessage(sa, { code: "WM-T1", category: "TIME", content: "Good {timeOfDay}, {firstName}. Let's make it a good one.", situations: ["MORNING"], active: true }, "Approved collection");
    await saveMessage(sa, { code: "WM-T2", category: "TIME", content: "A fresh {weekday} {timeOfDay}, {firstName}.", situations: ["MORNING"], active: true }, "Approved collection");
    await saveMessage(sa, { code: "WM-CO", category: "ROLE", roles: ["CREDIT_OFFICER_1"], content: "Your assessments are ready when you are, {firstName}.", active: true }, "Approved collection");
    await saveMessage(sa, { code: "WM-W1", category: "TIME", voices: ["WARMTH"], content: "Lovely to see you, {firstName}.", situations: ["MORNING"], active: true }, "Approved collection");

    const ret = await selectGreeting(db, await base({ sessionId: sid(), returned: 1 }));
    expect(ret.code).toBe("WM-R1");
    expect(ret.text).toBe("Welcome back, Ade. 1 request needs your attention.");

    // Returned work outranks the time of day; with none, the RM role message does not apply, so time of day is used.
    const s1 = sid();
    const a = await selectGreeting(db, await base({ sessionId: s1 }));
    expect(["WM-T1", "WM-T2"]).toContain(a.code);
    expect((await selectGreeting(db, await base({ sessionId: s1, returned: 1 }))).code).toBe(a.code); // same session, same greeting
    const b = await selectGreeting(db, await base({ sessionId: sid() }));
    expect(b.code).not.toBe(a.code); // the other one, since the first was seen recently
    const c = await selectGreeting(db, await base({ sessionId: sid() }));
    expect(["WM-T1", "WM-T2"]).toContain(c.code); // both seen: repeats rather than going without
    expect((await listMessages(db)).find((m) => m.code === "WM-W1")?.shown).toBe(0); // another companion's personality only
  });

  it("a special occasion is shown only when enabled for today, and never hides responsibilities", async () => {
    const sa = await ctxFor(SA);
    await saveMessage(sa, { code: "WM-EID", category: "OCCASION", content: "Eid Mubarak, {firstName}. Wishing you peace and blessings on {occasionName}.", active: true }, "Approved collection");
    await saveOccasion(sa, { code: "EID_FITR_2026", name: "Eid al-Fitr", kind: "ISLAMIC", startsOn: "2026-12-21", endsOn: "2026-12-22", enabled: false, source: "Test calendar entry" }, "Add test occasion");
    expect((await selectGreeting(db, await base({ sessionId: sid() }))).category).not.toBe("OCCASION");
    await saveOccasion(sa, { code: "EID_FITR_2026", name: "Eid al-Fitr", kind: "ISLAMIC", startsOn: "2026-12-21", endsOn: "2026-12-22", enabled: true, source: "Test calendar entry" }, "Enable it");
    const g = await selectGreeting(db, await base({ sessionId: sid(), returned: 1, outstanding: 1 }));
    expect(g.code).toBe("WM-EID");
    expect(g.followUp).toBe("You have 2 items awaiting your attention, including 1 returned request.");
    await expect(saveOccasion(sa, { code: "X1", name: "Something", kind: "ISLAMIC", startsOn: "2026-12-22", endsOn: "2026-12-21", enabled: true, source: "x calendar" }, "Bad dates")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(saveOccasion(sa, { code: "X2", name: "Something", kind: "ISLAMIC", startsOn: "2026-12-21", endsOn: "2026-12-21", enabled: true, source: "" }, "No source")).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await audits("SPECIAL_OCCASION_SAVED")).length).toBe(2);
  });

  it("only a Super Admin manages the library; every change is versioned and audited; import is all or nothing", async () => {
    await expect(saveMessage(await ctxFor("rm.ade@altbank.ng"), { code: "WM-X", category: "GENERAL", content: "Hello {firstName}." }, "Trying")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const sa = await ctxFor(SA);
    await expect(saveMessage(sa, { code: "WM-X", category: "GENERAL", content: "Hello — {firstName}." }, "Add")).rejects.toMatchObject({ code: "VALIDATION" });
    await saveMessage(sa, { code: "WM-X", category: "GENERAL", content: "Hello {firstName}." }, "Add a message");
    await saveMessage(sa, { code: "WM-X", category: "GENERAL", content: "Hello again, {firstName}." }, "Reword it");
    await setMessageActive(sa, "WM-X", true, "Approved");
    expect((await messageHistory(db, "WM-X")).map((h) => [h.version, h.snapshot.active])).toEqual([[3, true], [2, false], [1, false]]);
    await expect(db.query("DELETE FROM welcome_message_versions")).rejects.toThrow(/cannot be changed/);
    expect((await audits("WELCOME_MESSAGE_ADDED")).length).toBe(1);
    expect((await audits("WELCOME_MESSAGE_CHANGED")).length).toBe(1);
    expect((await audits("WELCOME_MESSAGE_ACTIVATED")).length).toBe(1);

    await expect(importMessages(sa, "WM-1 | GENERAL | Hello {firstName}.\nWM-2 | NOPE | Hi.", false, "Import collection")).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await listMessages(db)).length).toBe(1); // nothing saved from a failed import
    const r = await importMessages(sa, "# approved collection\nWM-1 | GENERAL | Hello {firstName}.\nWM-2 | time | Good {timeOfDay}, {firstName}. | 20", false, "Import collection");
    expect(r.count).toBe(2);
    const all = await listMessages(db);
    expect(all.find((m) => m.code === "WM-2")).toMatchObject({ category: "TIME", priority: 20, active: false });
    await selectGreeting(db, await base({ sessionId: sid() }));
    expect((await greetingUsage(db)).reduce((n, u) => n + u.shown, 0)).toBe(1);
  });
});
