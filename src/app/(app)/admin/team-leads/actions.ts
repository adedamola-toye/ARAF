"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { coverRmWithTeamLead, removeTeamLead, saveTeamLeadCoverage } from "@/server/domain/admin";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const list = (fd: FormData, k: string) => fd.getAll(k).map((v) => String(v).trim()).filter(Boolean);
const waitingNote = (n: number) => (n ? ` ${n} waiting request${n === 1 ? " was" : "s were"} assigned.` : "");

export async function saveCoverageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await saveTeamLeadCoverage(ctx, { staffId: s(fd, "staffId"), states: list(fd, "states"), teams: list(fd, "teams") });
    revalidatePath("/admin/team-leads");
    return { ok: true, message: (r.granted ? "Team Lead added." : "Coverage saved.") + waitingNote(r.assigned), nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function coverRmAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await coverRmWithTeamLead(ctx, s(fd, "leadId"), s(fd, "rmId"));
    revalidatePath("/admin/team-leads");
    return { ok: true, message: "Team Lead now covers this Relationship Manager." + waitingNote(r.assigned), nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeTeamLeadAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await removeTeamLead(ctx, s(fd, "staffId"));
    revalidatePath("/admin/team-leads");
    return { ok: true, message: "No longer a Team Lead. Their open reviews went to another Team Lead in scope, or to the exception queue.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
