"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { reassignCompanion, updateTeamMember } from "@/server/domain/araf-team";
import { VOICES, type Voice } from "@/lib/araf-team/voices";

export async function updateMemberAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const voice = String(fd.get("voice") ?? "");
    await updateTeamMember(
      ctx,
      String(fd.get("code") ?? ""),
      {
        designation: fd.has("designation") ? String(fd.get("designation")) : undefined,
        voice: (VOICES as readonly string[]).includes(voice) ? (voice as Voice) : undefined,
        active: fd.has("active") ? fd.get("active") === "true" : undefined,
        acceptsNew: fd.has("acceptsNew") ? fd.get("acceptsNew") === "true" : undefined,
      },
      String(fd.get("reason") ?? ""),
    );
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath("/admin/araf-team");
  return { ok: true, message: "Saved. The change is recorded with your reason.", nonce: Date.now() };
}

export async function reassignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await reassignCompanion(ctx, String(fd.get("staffId") ?? ""), String(fd.get("member") ?? ""), String(fd.get("reason") ?? ""));
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath("/admin/araf-team");
  return { ok: true, message: "Moved. The change is recorded with your reason.", nonce: Date.now() };
}
