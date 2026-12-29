import { notFound } from "next/navigation";
import { requireRole } from "../../../_lib/auth";
import { db } from "@/server/db";
import { insuranceDeskEntry, insuranceInstruction } from "@/server/domain/insurance";
import { formatDuration, formatLagos } from "@/server/time";
import { DeskDetail } from "../DeskViews";

export const metadata = { title: "Insurance desk" };
export const dynamic = "force-dynamic";

/** One request on the Insurance desk: the instruction as five steps, then upload and confirm. */
export default async function InsuranceDeskRequest({ params }: { params: Promise<{ id: string }> }) {
  await requireRole(["INSURANCE_DESK_OFFICER", "SUPER_ADMIN"]);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const entry = await insuranceDeskEntry(db, id);
  const ins = entry ? await insuranceInstruction(db, id) : null;
  if (!entry || !ins) notFound();
  const stopped = ["REJECTED", "WITHDRAWN", "EXPIRED", "COMPLETED", "CLOSED"].includes(entry.stage);
  const finished = ["COMPLETED", "CLOSED"].includes(entry.stage);
  return (
    <DeskDetail
      ins={ins}
      canAct={!stopped}
      canUpload={!["REJECTED", "WITHDRAWN", "EXPIRED"].includes(entry.stage)}
      canConfirm={!stopped && !finished}
      facts={{
        product: entry.product_label ?? "WakeelBoost",
        rm: entry.rm_name,
        approved: formatLagos(entry.queued_at),
        waiting: entry.confirmed_at ? null : formatDuration(Date.now() - new Date(entry.queued_at).getTime()),
      }}
    />
  );
}
