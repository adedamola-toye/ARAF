"use server";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { requestDocumentReading, revealReadingNumbers } from "@/server/domain/document-reader";
import { enqueueJob } from "@/server/autopilot";
import { db } from "@/server/db";

export async function readDocumentsNowAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    await requestDocumentReading(ctx, String(fd.get("applicationId") ?? ""), (j) => enqueueJob(db, { ...j, maxAttempts: 4 }));
    return { ok: true, message: "Queued. ARAF reads the documents one after the other; this page updates as each one is read.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function revealReadingNumbersAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  try {
    return { ok: true, data: await revealReadingNumbers(ctx, String(fd.get("readingId") ?? "")), nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
