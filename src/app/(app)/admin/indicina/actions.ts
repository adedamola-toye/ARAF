"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { recordIndicinaSignInTest, saveIndicinaCredentials } from "@/server/integrations/indicina/settings";
import { checkIndicinaSignIn, explainIndicinaSignIn } from "@/server/integrations/indicina/client";

export async function saveIndicinaAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await saveIndicinaCredentials(ctx, {
      clientId: String(fd.get("clientId") ?? ""),
      clientSecret: String(fd.get("clientSecret") ?? ""),
      baseUrl: String(fd.get("baseUrl") ?? ""),
      spoolApplicationId: String(fd.get("spoolApplicationId") ?? ""),
      reason: String(fd.get("reason") ?? ""),
    });
  } catch (e) {
    return toActionError(e);
  }
  revalidatePath("/admin/indicina");
  return { ok: true, message: "Saved. The secret is stored encrypted and will not be shown again. Use Test sign-in to check it.", nonce: Date.now() };
}

/** Requests an access token only: no check is run and nothing is billed. */
export async function testIndicinaAction(_p: ActionState, _fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = explainIndicinaSignIn(await checkIndicinaSignIn());
    await recordIndicinaSignInTest(ctx, r.ok, r.message);
    revalidatePath("/admin/indicina");
    return r.ok ? { ok: true, message: r.message, nonce: Date.now() } : { ok: false, error: r.message, nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
