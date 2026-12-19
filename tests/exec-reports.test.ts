import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { audits, outbox, resetDb, staffId } from "./helpers";
import { createSubmittedCase, ctxFor } from "@/server/demo/scenario";
import { dailyPeriod, execFigures, latestDuePeriod, weeklyPeriod } from "@/server/reports/exec-report";
import { addRecipient, audiences, distribution, parseTargetToKobo, removeRecipient, runExecReports, setExecSchedule, setLineTarget, setUnitHeadLine } from "@/server/reports/exec-distribution";
import { execEmail, execPdf, execSubject } from "@/server/reports/exec-render";

const N = (n: number) => n * 100;
const NONE = new Set<string>();

beforeEach(resetDb);

/** Record a disbursement for a request at a given instant (test data only). */
async function disburse(appId: string, kobo: number, at: Date) {
  const by = await staffId("superadmin@altbank.ng");
  await db.query(
    "INSERT INTO disbursements (application_id, amount_kobo, approved_amount_kobo, disbursed_on, transaction_ref, recorded_by, recorded_at) VALUES ($1,$2,$2,$3,$4,$5,$6)",
    [appId, kobo, at.toISOString().slice(0, 10), `TRX-${appId.slice(0, 8)}`, by, at],
  );
}

describe("Executive Management Report: timing", () => {
  it("daily goes out at 07:30 on business days covering the previous business day; Monday covers Friday to Sunday", () => {
    const tue = dailyPeriod("2027-01-12", NONE);
    expect(tue.sendAt.toISOString()).toBe("2027-01-12T06:30:00.000Z");
    expect([tue.cur.from.toISOString(), tue.cur.to.toISOString()]).toEqual(["2027-01-10T23:00:00.000Z", "2027-01-11T23:00:00.000Z"]);
    expect(tue.label).toBe("Monday 11 January 2027");
    const mon = dailyPeriod("2027-01-11", NONE);
    expect(mon.cur.from.toISOString()).toBe("2027-01-07T23:00:00.000Z"); // Friday 8 Jan 00:00 Lagos
    expect(mon.label).toBe("Friday 8 – Sunday 10 January 2027");
    expect(mon.trend).toHaveLength(8);
    // After a public holiday on Tuesday, Wednesday's report starts from Monday so nothing is missed.
    const wed = dailyPeriod("2027-01-13", new Set(["2027-01-12"]));
    expect(wed.cur.from.toISOString()).toBe("2027-01-10T23:00:00.000Z");
  });

  it("weekly goes out on Friday at 16:00 covering Monday 00:00 to Friday 16:00, compared with the same hours a week earlier", () => {
    const w = weeklyPeriod("2027-01-15");
    expect(w.sendAt.toISOString()).toBe("2027-01-15T15:00:00.000Z");
    expect(w.cur.from.toISOString()).toBe("2027-01-10T23:00:00.000Z");
    expect(w.prev.to.toISOString()).toBe("2027-01-08T15:00:00.000Z");
    expect([w.label, w.tag]).toEqual(["11–15 January 2027", "Week 2"]);
    expect(latestDuePeriod("WEEKLY", new Date("2027-01-15T14:59:00Z"), NONE, 16, 0, 3 * 86_400_000)).toBeNull(); // 15:59: not yet; last week's is past catch-up
    expect(latestDuePeriod("WEEKLY", new Date("2027-01-17T10:00:00Z"), NONE, 16, 0, 3 * 86_400_000)?.key).toBe("W2027-01-11"); // Sunday: caught up
    expect(latestDuePeriod("WEEKLY", new Date("2027-01-15T15:01:00Z"), NONE, 16, 0, 3 * 86_400_000)?.key).toBe("W2027-01-11");
    expect(latestDuePeriod("WEEKLY", new Date("2027-01-21T10:00:00Z"), NONE, 16, 0, 3 * 86_400_000)).toBeNull(); // six days late
    expect(latestDuePeriod("DAILY", new Date("2027-01-16T10:00:00Z"), NONE, 7, 30, 3 * 86_400_000)?.key).toBe("D2027-01-15"); // Saturday: Friday's
  });
});

describe("Report distribution: recipients", () => {
  it("accepts only @altbank.ng addresses, never twice, and only from a Super Admin; removal keeps the history", async () => {
    const admin = await ctxFor("superadmin@altbank.ng");
    await expect(addRecipient(admin, { report: "EXECUTIVE", email: "ceo@gmail.com", reason: "Executive team" })).rejects.toThrow(/altbank\.ng/);
    await expect(addRecipient(admin, { report: "EXECUTIVE", email: "ceo@altbank.ng.evil.com", reason: "Executive team" })).rejects.toThrow(/altbank\.ng/);
    const r = await addRecipient(admin, { report: "EXECUTIVE", email: "  CEO@AltBank.ng ", reason: "Executive team" });
    expect(r.email).toBe("ceo@altbank.ng");
    await expect(addRecipient(admin, { report: "EXECUTIVE", email: "ceo@altbank.ng", reason: "Again" })).rejects.toThrow(/already receives/);
    await expect(addRecipient(admin, { report: "REGIONAL", line: "MARS", email: "x@altbank.ng", reason: "Line" })).rejects.toThrow(/sales line/);
    const uh = await ctxFor("unit.head@altbank.ng");
    await expect(addRecipient(uh, { report: "EXECUTIVE", email: "cfo@altbank.ng", reason: "Executive team" })).rejects.toThrow(/Super Admin/);
    // The database refuses other domains too, whatever the caller.
    await expect(db.query("INSERT INTO report_recipients (report, email, reason, added_by, added_at) VALUES ('EXECUTIVE','a@gmail.com','x x x',$1,now())", [await staffId("superadmin@altbank.ng")])).rejects.toThrow();
    await expect(removeRecipient(admin, { id: r.id, reason: "" })).rejects.toThrow(/reason/);
    await removeRecipient(admin, { id: r.id, reason: "Left the executive team" });
    const d = await distribution(db, new Date());
    expect(d.executive).toHaveLength(0);
    expect(d.removed[0]).toMatchObject({ email: "ceo@altbank.ng", reason: "Left the executive team" });
    expect((await audits("REPORT_RECIPIENT_ADDED")).length).toBe(1);
    expect((await audits("REPORT_RECIPIENT_REMOVED")).length).toBe(1);
    // Can be added back after removal.
    await addRecipient(admin, { report: "EXECUTIVE", email: "ceo@altbank.ng", reason: "Rejoined" });
  });

  it("a Unit Head assigned to a sales line receives that line's report; only active Unit Heads can be assigned", async () => {
    const admin = await ctxFor("superadmin@altbank.ng");
    const uh = await staffId("unit.head@altbank.ng");
    await expect(setUnitHeadLine(admin, { staffId: await staffId("rm.ade@altbank.ng"), line: "DBC_NORTH", reason: "Not a Unit Head" })).rejects.toThrow(/Unit Head/);
    await setUnitHeadLine(admin, { staffId: uh, line: "DBC_NORTH", reason: "Heads DBC North" });
    await addRecipient(admin, { report: "REGIONAL", line: "DBC_NORTH", email: "north.lead@altbank.ng", reason: "Regional lead" });
    const a = await audiences(db);
    expect(a.find((x) => x.key === "DBC_NORTH")!.emails).toEqual(["north.lead@altbank.ng", "unit.head@altbank.ng"]);
    expect(a.find((x) => x.key === "DBC_SOUTH")!.emails).toEqual([]);
    // Moving them to another line moves the report; clearing stops it.
    await setUnitHeadLine(admin, { staffId: uh, line: "WAKEELBOOST", reason: "Moved to WakeelBoost" });
    expect((await audiences(db)).find((x) => x.key === "WAKEELBOOST")!.emails).toEqual(["unit.head@altbank.ng"]);
    await setUnitHeadLine(admin, { staffId: uh, line: "", reason: "No longer needed" });
    expect((await audiences(db)).find((x) => x.key === "WAKEELBOOST")!.emails).toEqual([]);
    // A Unit Head whose role ends stops receiving it.
    await setUnitHeadLine(admin, { staffId: uh, line: "DBC_SOUTH", reason: "Heads DBC South" });
    await db.query("UPDATE role_assignments SET active = false WHERE staff_id = $1 AND role = 'UNIT_HEAD'", [uh]);
    expect((await audiences(db)).find((x) => x.key === "DBC_SOUTH")!.emails).toEqual([]);
  });
});

describe("Targets", () => {
  it("2027 is ₦200bn: WakeelBoost ₦60bn and ₦140bn split equally between the three DBC lines; a month is one twelfth", async () => {
    const d = await distribution(db, new Date("2027-01-12T10:00:00Z"));
    const y = d.targets.find((t) => t.year === 2027)!;
    expect(y.totalKobo).toBe(N(200_000_000_000));
    expect(Object.fromEntries(y.rows.map((r) => [r.line, r.annualKobo]))).toEqual({ WAKEELBOOST: N(60_000_000_000), DBC_NORTH: 4666666666667, DBC_SOUTH: 4666666666667, DBC_MO: 4666666666666 });
    const f = await execFigures(db, { kind: "BANK" }, weeklyPeriod("2027-01-15"));
    expect(f.month.targetKobo).toBe(Math.round(N(200_000_000_000) / 12));
    const wb = await execFigures(db, { kind: "LINE", line: "WAKEELBOOST" }, weeklyPeriod("2027-01-15"));
    expect(wb.month.targetKobo).toBe(N(5_000_000_000));
    // December 2026 has no target: none is shown or invented.
    expect((await execFigures(db, { kind: "BANK" }, weeklyPeriod("2026-12-18"))).month.targetKobo).toBeNull();
  });

  it("a Super Admin can change a line's target; the previous value is kept", async () => {
    const admin = await ctxFor("superadmin@altbank.ng");
    expect(parseTargetToKobo("50bn")).toBe(N(50_000_000_000));
    expect(parseTargetToKobo("₦46,666,666,667")).toBe(N(46_666_666_667));
    expect(parseTargetToKobo("500m")).toBe(N(500_000_000));
    expect(parseTargetToKobo("lots")).toBeNull();
    await setLineTarget(admin, { line: "DBC_NORTH", year: 2027, annualKobo: N(50_000_000_000), reason: "Rebalanced after review" });
    const rows = (await db.query("SELECT annual_kobo::text AS v, superseded_at FROM sales_line_targets WHERE line = 'DBC_NORTH' AND year = 2027 ORDER BY set_at")).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].superseded_at).not.toBeNull();
    expect(rows[1].v).toBe(String(N(50_000_000_000)));
    await expect(setLineTarget(await ctxFor("unit.head@altbank.ng"), { line: "DBC_NORTH", year: 2027, annualKobo: 1, reason: "Mine" })).rejects.toThrow(/Super Admin/);
  });
});

describe("Figures", () => {
  it("counts disbursements in the period, compares with the same hours last week, and splits by sales line", async () => {
    const p = weeklyPeriod("2027-01-15");
    const now = new Date("2027-01-12T10:00:00Z");
    const wb = await createSubmittedCase({ initiator: "RM", amountKobo: N(2_000_000), now });
    const north = await createSubmittedCase({ initiator: "RM", amountKobo: N(3_000_000), now });
    const mo = await createSubmittedCase({ initiator: "MERCHANT_OFFICER", amountKobo: N(1_000_000), now });
    const before = await createSubmittedCase({ initiator: "RM", amountKobo: N(4_000_000), now });
    // Make two of them retail: one by a DBC North RM, one by a Merchant Officer.
    await db.query("UPDATE applications SET product_code = 'VENDOR_FINANCING', product_label = 'Vendor Financing' WHERE id = ANY($1::uuid[])", [[north, mo]]);
    const rm = await staffId("rm.ade@altbank.ng");
    await db.query("INSERT INTO rm_classifications (staff_id, segment, dbc_region, reason) VALUES ($1,'DBC','NORTH','DBC North RM') ON CONFLICT (staff_id) DO UPDATE SET segment = 'DBC', dbc_region = 'NORTH'", [rm]);
    await db.query("UPDATE applications SET initiator_id = $2 WHERE id = $1", [north, rm]);
    await disburse(wb, N(2_000_000), new Date("2027-01-12T09:00:00Z"));
    await disburse(north, N(3_000_000), new Date("2027-01-15T14:00:00Z")); // Friday 15:00 Lagos: inside
    await disburse(mo, N(1_000_000), new Date("2027-01-15T15:30:00Z")); // Friday 16:30 Lagos: after the cut-off
    await disburse(before, N(4_000_000), new Date("2027-01-06T10:00:00Z")); // last week
    const f = await execFigures(db, { kind: "BANK" }, p);
    expect(f.disbursed).toMatchObject({ kobo: N(5_000_000), count: 2, prevKobo: N(4_000_000) });
    expect(Math.round(f.disbursed.changePct!)).toBe(25);
    expect(f.disbursed.trend).toHaveLength(8);
    expect(f.areas.map((a) => [a.name, a.kobo])).toEqual([
      ["DBC North", N(3_000_000)],
      ["WakeelBoost", N(2_000_000)],
    ]);
    expect(f.products.map((x) => x.name)).toEqual(["Vendor Financing", "WakeelBoost"]);
    const n = await execFigures(db, { kind: "LINE", line: "DBC_NORTH" }, p);
    expect(n.disbursed.kobo).toBe(N(3_000_000));
    expect((await execFigures(db, { kind: "LINE", line: "DBC_MO" }, p)).disbursed.kobo).toBe(0);
    // The email and PDF carry no customer names or identifiers.
    const mail = execEmail(f, "https://araf.example/email/alternative-bank-logo.png");
    const names = (await db.query("SELECT customer_name FROM applications")).rows.map((r) => String(r.customer_name)).filter(Boolean);
    for (const nm of names) expect(mail.html).not.toContain(nm);
    expect(mail.html).toContain("Dear Leaders,");
    expect(mail.html).toContain("Cheers,<br><b>Retail Asset Factory</b>");
    expect(mail.text).not.toMatch(/\d{11}/);
    expect(execSubject(f)).toBe("Retail Asset Factory · Week 2 · ₦5m disbursed (+25%), behind pace for January");
    const pdf = Buffer.from(await execPdf(f));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("Sending", () => {
  it("queues each list its report with the PDF attached, once per period; switched off sends nothing", async () => {
    const admin = await ctxFor("superadmin@altbank.ng");
    await addRecipient(admin, { report: "EXECUTIVE", email: "ceo@altbank.ng", reason: "Executive team" });
    await addRecipient(admin, { report: "EXECUTIVE", email: "cfo@altbank.ng", reason: "Executive team" });
    await setUnitHeadLine(admin, { staffId: await staffId("unit.head@altbank.ng"), line: "WAKEELBOOST", reason: "Heads WakeelBoost" });
    const at = new Date("2027-01-15T15:05:00Z"); // Friday 16:05 Lagos
    const r = await runExecReports(at);
    expect(r.weekly).toBe(3);
    const mails = await outbox("EXEC_REPORT");
    const weekly = mails.filter((m) => m.dedupe_key.startsWith("exec:EXEC_WEEKLY_REPORT"));
    expect(weekly.map((m) => m.to_addresses[0]).sort()).toEqual(["ceo@altbank.ng", "cfo@altbank.ng", "unit.head@altbank.ng"]);
    const toUh = weekly.find((m) => m.to_addresses[0] === "unit.head@altbank.ng")!;
    expect(toUh.subject).toMatch(/^Retail Asset Factory · WakeelBoost · Week 2 · /);
    expect(toUh.report_file_ids).toHaveLength(1);
    const file = (await db.query("SELECT filename, content FROM report_files WHERE id = $1", [toUh.report_file_ids[0]])).rows[0];
    expect(file.filename).toBe("ARAF-WakeelBoost-Report-Week2-2027.pdf");
    expect(Buffer.from(file.content).subarray(0, 5).toString()).toBe("%PDF-");
    // Each address gets one copy of the period, even if the worker runs again.
    await runExecReports(new Date(at.getTime() + 60_000));
    expect((await outbox("EXEC_REPORT")).filter((m) => m.dedupe_key.startsWith("exec:EXEC_WEEKLY_REPORT")).length).toBe(3);
    expect((await audits("EXEC_REPORT_RUN")).length).toBeGreaterThanOrEqual(1);
    // Switched off: the next week sends nothing.
    await setExecSchedule(admin, { kind: "WEEKLY", enabled: false });
    expect((await runExecReports(new Date("2027-01-22T15:05:00Z"))).weekly).toBe(0);
  });
});
