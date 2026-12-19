import { notFound, redirect } from "next/navigation";
import { requireUser } from "../../../_lib/auth";
import { db } from "@/server/db";
import { DomainError } from "@/server/errors";
import { getCase } from "@/server/domain/views";
import { isEnabled } from "@/server/domain/switches";
import { RetailEdit } from "../../../(app)/requests/[id]/edit/RetailEdit";

export const metadata = { title: "Request" };

/**
 * The retail request, one step per screen. Same access as the full form: only the initiator, on a draft or a
 * request returned to them, and never while ARAF is analysing a submission. Anything else goes to the request page.
 */
export default async function Journey({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string; new?: string }> }) {
  const { ctx, session } = await requireUser();
  const { id } = await params;
  if (!(await isEnabled(db, "ARAF_JOURNEY"))) redirect(`/requests/${id}/edit`);
  let c;
  try {
    c = await getCase(ctx, id);
  } catch (e) {
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const app = c.app;
  if ((app as { analysis_hold?: unknown }).analysis_hold) redirect(`/requests/${id}`);
  const myTask = c.openTask && c.openTask.assignee_id === session.staffId && c.openTask.stage === "INITIATOR_CORRECTION" ? c.openTask : null;
  if (app.workflow !== "RETAIL" || app.initiator_id !== session.staffId || !(app.stage === "DRAFT" || myTask)) redirect(`/requests/${id}`);
  const sp = await searchParams;
  return <RetailEdit c={c} staffId={session.staffId} sessionId={session.sessionId} mode="INITIATOR" journey={{ step: sp.step ?? "customer", newVendor: sp.new === "1" }} />;
}
