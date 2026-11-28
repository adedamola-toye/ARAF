"use server";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { cancelJob, resolveAlert, retryJob } from "@/server/autopilot";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export async function jobRecoveryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    if (s(fd, "op") === "cancel") {
      await cancelJob(ctx, s(fd, "jobId"), s(fd, "reason"));
      return { ok: true, message: "Task cancelled. Its history is kept.", nonce: Date.now() };
    }
    await retryJob(ctx, s(fd, "jobId"), s(fd, "reason"));
    return { ok: true, message: "Task restarted. It runs on the next worker cycle with three more attempts.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function resolveAlertAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await resolveAlert(ctx, s(fd, "alertId"), s(fd, "note"));
    return { ok: true, message: "Alert resolved.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
