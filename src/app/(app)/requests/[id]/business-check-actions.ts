"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { acknowledgeBusinessChecks, rerunBusinessCheck } from "@/server/domain/business-checks";

/** The credit reviewer records why the request can go forward with the business checks as they stand. */
export async function acknowledgeBusinessChecksAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = String(fd.get("applicationId") ?? "");
  try {
    await acknowledgeBusinessChecks(ctx, appId, String(fd.get("reason") ?? ""));
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath(`/requests/${appId}`);
  return { ok: true, message: "Reason recorded. You can now move the request on; the approvers will see it.", nonce: Date.now() };
}

export async function rerunBusinessCheckAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = String(fd.get("applicationId") ?? "");
  try {
    await rerunBusinessCheck(ctx, String(fd.get("checkId") ?? ""));
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath(`/requests/${appId}`);
  return { ok: true, message: "The check will run again shortly.", nonce: Date.now() };
}
