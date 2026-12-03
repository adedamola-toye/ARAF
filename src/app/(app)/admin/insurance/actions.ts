"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { saveInsuranceSettings } from "@/server/domain/insurance";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function saveInsuranceSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await saveInsuranceSettings(ctx, {
      enabled: fd.get("enabled") === "on",
      totalPercent: s(fd, "totalPercent"),
      partnerPercent: s(fd, "partnerPercent"),
      collectionsAccountNo: s(fd, "collectionsAccountNo"),
      collectionsAccountName: s(fd, "collectionsAccountName"),
      partnerAccountName: s(fd, "partnerAccountName"),
      partnerBank: s(fd, "partnerBank"),
      partnerAccountNo: s(fd, "partnerAccountNo"),
      remainderAccountNo: s(fd, "remainderAccountNo"),
      narrationPrefix: s(fd, "narrationPrefix"),
      reason: s(fd, "reason"),
    });
    revalidatePath("/admin/insurance");
    return { ok: true, message: "Insurance settings saved. New instructions use them; confirmations already given are unchanged.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
