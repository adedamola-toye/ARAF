"use server";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { importBranches, importStaffAttribution } from "@/server/domain/booking-directory";

export async function bookingDirectoryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose the file (.csv or .xlsx)." };
  const dryRun = String(fd.get("intent") ?? "") !== "import";
  const kind = String(fd.get("kind") ?? "");
  try {
    const args = { filename: file.name, data: Buffer.from(await file.arrayBuffer()), dryRun };
    const summary = kind === "staff" ? await importStaffAttribution(ctx, args) : await importBranches(ctx, args);
    const changes = summary.created + summary.updated;
    return {
      ok: true,
      data: summary,
      message: dryRun ? `Preview ready: ${changes} change(s), ${summary.unchanged} unchanged, ${summary.errors.length} problem(s). Nothing has been saved yet.` : `Imported: ${summary.created} added, ${summary.updated} updated.`,
      nonce: Date.now(),
    };
  } catch (e) {
    return toActionError(e);
  }
}
