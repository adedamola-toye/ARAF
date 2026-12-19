"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { invalid } from "@/server/errors";
import { addRecipient, parseTargetToKobo, removeRecipient, sendExecTest, setExecSchedule, setLineTarget, setUnitHeadLine } from "@/server/reports/exec-distribution";
import { LINE_LABELS, isSalesLine } from "@/server/reports/exec-report";
import { formatKobo } from "@/server/money";

const PATH = "/reports/distribution";
const s = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const done = (message: string): ActionState => {
  revalidatePath(PATH);
  return { ok: true, message, nonce: Date.now() };
};

export async function addRecipientAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const report = s(fd, "report") === "REGIONAL" ? "REGIONAL" : "EXECUTIVE";
    const r = await addRecipient(ctx, { report, line: s(fd, "line") || null, email: s(fd, "email"), reason: s(fd, "reason") });
    return done(`${r.email} will receive the ${report === "EXECUTIVE" ? "Executive Management Report" : `${LINE_LABELS[s(fd, "line") as keyof typeof LINE_LABELS]} report`}.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function removeRecipientAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await removeRecipient(ctx, { id: s(fd, "id"), reason: s(fd, "reason") });
    return done(`${r.email} removed. It stays in the history below.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function setUnitHeadLineAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await setUnitHeadLine(ctx, { staffId: s(fd, "staffId"), line: s(fd, "line"), reason: s(fd, "reason") });
    return done(r.line ? `Assigned to the ${LINE_LABELS[r.line as keyof typeof LINE_LABELS]} report.` : "This Unit Head no longer receives a sales-line report.");
  } catch (e) {
    return toActionError(e);
  }
}

export async function setLineTargetAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const kobo = parseTargetToKobo(s(fd, "amount"));
    if (kobo === null) throw invalid("Enter the annual target, e.g. 60bn or 46,666,666,667.", { amount: "Enter the annual target." });
    const line = s(fd, "line");
    if (!isSalesLine(line)) throw invalid("Choose the sales line.");
    await setLineTarget(ctx, { line, year: Number(s(fd, "year")), annualKobo: kobo, reason: s(fd, "reason") });
    return done(`${LINE_LABELS[line]} ${s(fd, "year")} target set to ${formatKobo(kobo)}.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function setScheduleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const kind = s(fd, "kind") === "DAILY" ? "DAILY" : "WEEKLY";
    const on = s(fd, "enabled") === "true";
    await setExecSchedule(ctx, { kind, enabled: on });
    return done(`${kind === "DAILY" ? "Daily" : "Weekly"} reports switched ${on ? "on" : "off"}.`);
  } catch (e) {
    return toActionError(e);
  }
}

export async function sendTestAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    const r = await sendExecTest(ctx, { kind: s(fd, "kind") === "DAILY" ? "DAILY" : "WEEKLY", audience: s(fd, "audience") });
    return { ok: true, message: `Test ${r.report} for ${r.period} queued to ${r.to}.`, nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
