"use server";
import { redirect } from "next/navigation";
import { requireUser } from "../../_lib/auth";
import { toActionError, type ActionState } from "../../_lib/action";
import {
  activateTemplate,
  approveTemplate,
  createDocxTemplateVersion,
  addGroupMember,
  adminAssignTask,
  createTemplateVersion,
  grantRole,
  isSuperAdmin,
  provisionStaff,
  bulkProvisionStaff,
  bulkGrantRole,
  removeGroupMember,
  revokeRole,
  setStaffStatus,
  updateStaff,
  updateMonthlySchedule,
  updateDhWeeklySchedule,
} from "@/server/domain/admin";
import { retryOutbox } from "@/server/jobs/outbox";
import { sendDhTestReport } from "@/server/jobs/dh-weekly";
import { auditOutsideTx } from "@/server/audit";
import { updatePricingSettings } from "@/server/domain/pricing";
import { updateSecondSignatory } from "@/server/domain/signatory";
import { importDirectory } from "@/server/domain/directory";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
type Op = (fd: FormData, ctx: Awaited<ReturnType<typeof requireUser>>["ctx"]) => Promise<string | void>;

async function run(fd: FormData, op: Op, ok: string): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await op(fd, ctx);
    return { ok: true, message: typeof r === "string" ? r : ok, nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** Super Admin: add a person to the bank directory and staff list, then go to their page to assign a role. */
export async function provisionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  let id: string;
  try {
    id = await provisionStaff(ctx, { email: s(fd, "email"), fullName: s(fd, "fullName"), addToDirectory: true });
  } catch (e) {
    return toActionError(e);
  }
  redirect(`/admin/staff/${id}?created=1`);
}
export const grantRoleAction = async (_p: ActionState, fd: FormData) =>
  run(fd, (f, ctx) => grantRole(ctx, { staffId: s(f, "staffId"), role: s(f, "role"), region: s(f, "region") || null, regions: f.getAll("regions").map(String).filter(Boolean), businessUnit: s(f, "businessUnit") || null, team: s(f, "team") || null }), "Role granted.");
export const revokeRoleAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => revokeRole(ctx, { staffId: s(f, "staffId"), role: s(f, "role") }), "Role revoked. Any open tasks under this role were moved to Assignment exceptions.");
export const statusAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => setStaffStatus(ctx, s(f, "staffId"), s(f, "status") === "SUSPENDED" ? "SUSPENDED" : "ACTIVE"), "Status updated.");
export const updateStaffAction = async (_p: ActionState, fd: FormData) =>
  run(fd, (f, ctx) => updateStaff(ctx, { staffId: s(f, "staffId"), fullName: s(f, "fullName"), region: s(f, "region") || null, businessUnit: s(f, "businessUnit") || null }), "Staff details updated.");
export const addMemberAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => addGroupMember(ctx, s(f, "group"), s(f, "email")), "Recipient added.");
export const removeMemberAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => removeGroupMember(ctx, s(f, "group"), s(f, "email")), "Recipient removed.");
export const assignTaskAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => adminAssignTask(ctx, s(f, "taskId"), s(f, "staffId"), s(f, "note")), "Task assigned.");
export const createTemplateAction = async (_p: ActionState, fd: FormData) =>
  run(fd, async (f, ctx) => {
    await createTemplateVersion(ctx, { name: s(f, "name"), bodyHtml: String(f.get("bodyHtml") ?? ""), productionApproved: f.get("productionApproved") === "on", notes: s(f, "notes") });
  }, "Template version saved as draft. Activate it to use it for new offers.");
export const activateTemplateAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => activateTemplate(ctx, s(f, "templateId")), "Template activated.");
export const scheduleAction = async (_p: ActionState, fd: FormData) =>
  run(fd, (f, ctx) =>
    updateMonthlySchedule(ctx, {
      enabled: f.get("enabled") === "on",
      dayOfMonth: Number(s(f, "dayOfMonth")),
      hour: Number(s(f, "hour")),
      minute: Number(s(f, "minute")),
      recipientIds: f.getAll("recipients").map(String),
    }), "Monthly schedule saved.");
export const dhTestSendAction = async (_p: ActionState, fd: FormData) =>
  run(fd, async (f, ctx) => {
    const r = await sendDhTestReport(ctx, s(f, "target") === "ME" ? "ME" : "DIVISIONAL_HEADS");
    return `Test report queued for ${r.to.join(", ")}. It usually arrives within a minute or two.`;
  }, "Test report queued.");
export const dhScheduleAction = async (_p: ActionState, fd: FormData) =>
  run(fd, (f, ctx) =>
    updateDhWeeklySchedule(ctx, {
      enabled: f.get("enabled") === "on",
      hour: Number(s(f, "hour")),
      minute: Number(s(f, "minute")),
      recipientIds: f.getAll("recipients").map(String),
      teamEnabled: f.get("teamEnabled") === "on",
    }), "Weekly reports saved.");
export const retryOutboxAction = async (_p: ActionState, fd: FormData) =>
  run(fd, async (f, ctx) => {
    if (!(await isSuperAdmin(ctx.actor!.staffId))) throw new Error("forbidden");
    await retryOutbox(s(f, "outboxId"));
    await auditOutsideTx(ctx, { action: "EMAIL_RETRY_REQUESTED", actorRole: "SUPER_ADMIN", details: { outboxId: s(f, "outboxId") } });
  }, "Message re-queued.");
export async function uploadTemplateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose the .docx template file." };
  try {
    await createDocxTemplateVersion(ctx, {
      name: s(fd, "name"),
      applicantType: s(fd, "applicantType"),
      filename: file.name,
      data: Buffer.from(await file.arrayBuffer()),
      productionApproved: fd.get("productionApproved") === "on",
      notes: s(fd, "notes"),
    });
    return { ok: true, message: "Template version saved as draft. Activate it to use it for new offers.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
export const approveTemplateAction = async (_p: ActionState, fd: FormData) => run(fd, (f, ctx) => approveTemplate(ctx, s(f, "templateId")), "Template approved for production offers.");
export async function pricingSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const eff = s(fd, "effectiveFrom");
  try {
    const r = await updatePricingSettings(ctx, {
      maxTenorMonths: Number(s(fd, "maxTenorMonths")),
      shortRatePercent: s(fd, "shortRatePercent"),
      longRatePercent: s(fd, "longRatePercent"),
      // datetime-local is Lagos wall-clock time (WAT, UTC+1)
      effectiveFrom: eff ? new Date(`${eff}:00+01:00`) : null,
      reason: s(fd, "reason"),
    });
    return { ok: true, message: `Pricing settings v${r.version} saved, effective ${r.effectiveFrom.toISOString()}. Existing assessments keep their snapshot.`, nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
export const signatoryAction = async (_p: ActionState, fd: FormData) =>
  run(fd, async (f, ctx) => {
    await updateSecondSignatory(ctx, { name: s(f, "name"), title: s(f, "title"), reason: s(f, "reason") });
  }, "Signatory saved. It applies to offer letters generated from now on; letters already generated are unchanged.");
export async function directoryImportAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose the directory file (.xlsx or .csv)." };
  const mode = s(fd, "mode") === "REPLACE" ? "REPLACE" : "MERGE";
  const intent = s(fd, "intent");
  try {
    const summary = await importDirectory(ctx, { filename: file.name, data: Buffer.from(await file.arrayBuffer()), mode, dryRun: intent !== "import" });
    return {
      ok: true,
      data: summary,
      message: summary.applied ? `Directory imported: ${summary.added} added, ${summary.updated} updated, ${summary.deactivated} deactivated.` : "Preview ready. Nothing has been saved yet.",
      nonce: Date.now(),
    };
  } catch (e) {
    return toActionError(e);
  }
}

/** Bulk staff upload: "check" (nothing saved) or "provision" (valid new rows created; problems reported). */
export async function bulkStaffAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose the staff file first.", nonce: Date.now() };
    const summary = await bulkProvisionStaff(ctx, {
      filename: file.name,
      data: Buffer.from(await file.arrayBuffer()),
      dryRun: s(fd, "intent") !== "provision",
      addToDirectory: fd.get("addToDirectory") === "on",
    });
    return { ok: true, data: summary, nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** Assign one role to every ticked staff member. */
export async function bulkGrantAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await bulkGrantRole(ctx, { staffIds: fd.getAll("staffId").map(String), role: s(fd, "role"), region: s(fd, "region") || null, regions: fd.getAll("regions").map(String).filter(Boolean), team: s(fd, "team") || null });
    const parts = [`Assigned to ${r.granted} staff member${r.granted === 1 ? "" : "s"}`];
    if (r.alreadyHeld) parts.push(`${r.alreadyHeld} already had it`);
    if (r.failed.length) parts.push(`${r.failed.length} could not be assigned (see below)`);
    return { ok: true, message: parts.join("; ") + ".", data: r, nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
