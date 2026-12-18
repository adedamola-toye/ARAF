import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor, createSubmittedCase } from "@/server/demo/scenario";
import { closeRequestAsAdmin } from "@/server/domain/retail";
import { getCase } from "@/server/domain/views";

const N = (n: number) => n * 100;

beforeEach(async () => {
  await resetDb();
});

describe("Super Admin request closure", () => {
  it("closes a request with closure feedback shown on it, cancels open work and notifies the initiator", async () => {
    const id = await createSubmittedCase({ initiator: "RM", amountKobo: N(1_000_000) });
    const initiator = await ctxFor("rm.ade@altbank.ng");
    const sa = await ctxFor("superadmin@altbank.ng");

    await expect(closeRequestAsAdmin(initiator, id, "Customer asked to withdraw the request.")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(closeRequestAsAdmin(sa, id, "x")).rejects.toMatchObject({ code: "VALIDATION" });

    const feedback = "Closed: duplicate request raised by the customer's authorised officer.";
    const result = await closeRequestAsAdmin(sa, id, feedback);
    expect(result.closedAt).toBeTruthy();

    const app = (await db.query("SELECT * FROM applications WHERE id = $1", [id])).rows[0];
    expect(app).toMatchObject({ stage: "CLOSED", status: "CLOSED", closure_feedback: feedback, closed_by: sa.actor!.staffId });
    expect(app.closed_at).toBeTruthy();

    const open = (await db.query("SELECT count(*)::int AS n FROM tasks WHERE application_id = $1 AND status = 'OPEN'", [id])).rows[0];
    expect(open.n).toBe(0);
    const cancelled = (await db.query("SELECT status, outcome FROM tasks WHERE application_id = $1 AND status = 'CANCELLED'", [id])).rows;
    expect(cancelled).toEqual([{ status: "CANCELLED", outcome: "CLOSED_BY_ADMIN" }]);

    const detail = await getCase(initiator, id);
    expect(detail.app.closure_feedback).toBe(feedback);

    const audited = (await db.query("SELECT action, reason, actor_role FROM audit_events WHERE application_id = $1 AND action = 'REQUEST_CLOSED_BY_ADMIN'", [id])).rows;
    expect(audited).toEqual([{ action: "REQUEST_CLOSED_BY_ADMIN", reason: feedback, actor_role: "SUPER_ADMIN" }]);

    const notes = (await db.query("SELECT recipient_id, kind, body FROM notifications WHERE application_id = $1 AND kind = 'REQUEST_CLOSED'", [id])).rows;
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.some((n) => n.recipient_id === initiator.actor!.staffId)).toBe(true);
    expect(notes.every((n) => String(n.body).includes(feedback))).toBe(true);

    const mail = (await db.query("SELECT to_addresses, body_text FROM notification_outbox WHERE application_id = $1 AND kind = 'REQUEST_CLOSED'", [id])).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].to_addresses).toContain("rm.ade@altbank.ng");
    expect(mail[0].body_text).toContain(feedback);

    await expect(closeRequestAsAdmin(sa, id, "Trying to close it twice.")).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
