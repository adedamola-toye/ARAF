"use server";
import { requireUser } from "../_lib/auth";
import { db } from "@/server/db";
import { recordExperience, GUIDANCE_MODES, type GuidanceMode } from "@/server/domain/araf-team";
import { isEnabled } from "@/server/domain/switches";

/** Records the signed-in person's own companion settings. Nothing here touches a facility. */
export async function companionEventAction(kind: "WELCOMED" | "BRIEFED" | "MODE" | "MINIMISE", value?: string | boolean) {
  const { ctx } = await requireUser({ touch: false });
  if (!(await isEnabled(db, "ARAF_TEAM"))) return;
  if (kind === "WELCOMED" || kind === "BRIEFED") await recordExperience(db, ctx, { kind });
  else if (kind === "MODE" && typeof value === "string" && (GUIDANCE_MODES as readonly string[]).includes(value)) await recordExperience(db, ctx, { kind, mode: value as GuidanceMode });
  else if (kind === "MINIMISE" && typeof value === "boolean") await recordExperience(db, ctx, { kind, minimised: value });
}
