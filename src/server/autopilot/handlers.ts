/**
 * Autopilot handlers registered in Phase 0. Later phases add assessment, terms, documents, conditions precedent
 * and transaction preparation handlers here.
 */
import { db } from "../db";
import { registerHandler } from "./index";
import { TERMINAL_STAGES } from "../domain/stages";

let registered = false;

export function registerAutopilotHandlers() {
  if (registered) return;
  registered = true;

  // After every stage change: record who now owns the facility. A facility with no owner is flagged by the
  // stall sweep after its grace period; this job records the outcome of each hand-over.
  registerHandler(
    {
      kind: "OWNER_CHECK",
      label: "Confirm the facility has an owner after a stage change",
      maxAttempts: 3,
      async run(_ctx, job) {
        if (!job.application_id) return { skipped: "no facility" };
        const a = (await db.query<{ stage: string; suspended_at: Date | null }>("SELECT stage, suspended_at FROM applications WHERE id = $1", [job.application_id])).rows[0];
        if (!a) throw new Error("Facility not found.");
        if ((TERMINAL_STAGES as readonly string[]).includes(a.stage)) return { stage: a.stage, owner: "none needed (finished)" };
        if (a.suspended_at) return { stage: a.stage, owner: "none needed (suspended)" };
        const t = (
          await db.query<{ assignee_id: string | null; assignee_role: string; email: string | null }>(
            "SELECT t.assignee_id, t.assignee_role, s.email FROM tasks t LEFT JOIN staff s ON s.id = t.assignee_id WHERE t.application_id = $1 AND t.status = 'OPEN' ORDER BY t.seq DESC LIMIT 1",
            [job.application_id],
          )
        ).rows[0];
        return { stage: a.stage, owner: t?.email ?? null, role: t?.assignee_role ?? null };
      },
    },
    [{ event: "STAGE_CHANGED" }],
  );
}
