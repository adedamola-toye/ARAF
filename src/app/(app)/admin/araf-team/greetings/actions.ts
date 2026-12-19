"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../../_lib/auth";
import { toActionError, type ActionState } from "../../../../_lib/action";
import { importMessages, saveMessage, saveOccasion, setMessageActive } from "@/server/domain/greeting-library";
import type { GreetingCategory } from "@/lib/araf-team/greeting-template";

const list = (fd: FormData, k: string) => fd.getAll(k).map(String).filter(Boolean);
const done = (message: string): ActionState => {
  revalidatePath("/admin/araf-team/greetings");
  return { ok: true, message, nonce: Date.now() };
};

export async function saveMessageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await saveMessage(
      ctx,
      {
        code: String(fd.get("code") ?? ""),
        category: String(fd.get("category") ?? "") as GreetingCategory,
        content: String(fd.get("content") ?? ""),
        roles: list(fd, "roles"),
        voices: list(fd, "voices"),
        situations: String(fd.get("situations") ?? "").split(",").map((x) => x.trim()).filter(Boolean),
        priority: Number(fd.get("priority") ?? 100),
        active: fd.get("active") === "on",
      },
      String(fd.get("reason") ?? ""),
    );
  } catch (e) {
    return toActionError(e);
  }
  return done("Saved as a new version. The change is recorded with your reason.");
}

export async function toggleMessageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const on = fd.get("active") === "true";
  try {
    await setMessageActive(ctx, String(fd.get("code") ?? ""), on, String(fd.get("reason") ?? ""));
  } catch (e) {
    return toActionError(e);
  }
  return done(on ? "Turned on." : "Turned off.");
}

export async function importAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await importMessages(ctx, String(fd.get("text") ?? ""), fd.get("activate") === "on", String(fd.get("reason") ?? ""));
    return done(`Imported ${r.count} ${r.count === 1 ? "message" : "messages"}.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function occasionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await saveOccasion(
      ctx,
      {
        code: String(fd.get("code") ?? ""),
        name: String(fd.get("name") ?? ""),
        kind: String(fd.get("kind") ?? "") as "ISLAMIC" | "NATIONAL" | "BANK",
        startsOn: String(fd.get("startsOn") ?? ""),
        endsOn: String(fd.get("endsOn") ?? ""),
        enabled: fd.get("enabled") === "on",
        source: String(fd.get("source") ?? ""),
      },
      String(fd.get("reason") ?? ""),
    );
  } catch (e) {
    return toActionError(e);
  }
  return done("Occasion saved.");
}
