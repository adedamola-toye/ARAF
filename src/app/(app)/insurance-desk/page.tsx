import Link from "next/link";
import { requireRole } from "../../_lib/auth";
import { db } from "@/server/db";
import { insuranceDeskQueue, insuranceInstruction, insuranceSettings } from "@/server/domain/insurance";
import { formatDuration } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { InsuranceDeskHero } from "../requests/[id]/InsuranceCard";
import { DeskTile } from "./DeskViews";

export const metadata = { title: "Insurance desk" };
export const dynamic = "force-dynamic";

/**
 * The Insurance desk: every request whose Divisional Head (final) approval is in drops here, oldest first, for the
 * Insurance Desk Officer to process the Takaful insurance, upload the evidence and confirm. ARAF does not move money.
 */
export default async function InsuranceDesk({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await requireRole(["INSURANCE_DESK_OFFICER", "SUPER_ADMIN"]);
  const sp = await searchParams;
  const done = sp.tab === "done";
  const settings = await insuranceSettings(db);
  const rows = await insuranceDeskQueue(db, { done, limit: done ? 100 : 200 });
  const pendingCount = done ? (await insuranceDeskQueue(db)).length : rows.length;
  const cards = (await Promise.all(rows.map((r) => insuranceInstruction(db, r.id)))).filter((x): x is NonNullable<typeof x> => !!x);
  const amounts = new Map(cards.map((c) => [c.applicationId, c.split.totalKobo]));
  const now = Date.now();
  return (
    <>
      <PageHeader
        eyebrow="Work"
        title="Insurance desk"
        intro="Every live request that has reached offer preparation drops here the moment the Divisional Head gives final approval, including requests that reached it earlier or came back after a correction. Debit, transfer, upload the evidence and confirm. No money to debit? Step it down: it waits for the customer and resumes by itself when you confirm."
      />
      {!settings?.enabled && <p className="card">The insurance instruction is switched off (Administration → Insurance settings), so nothing is waiting here.</p>}
      {(() => {
        const pending = done ? [] : cards;
        const held = done ? 0 : rows.filter((r) => r.no_funds_at).length;
        const oldest = !done && rows[0] ? formatDuration(now - new Date(rows[0].queued_at).getTime()) : null;
        return !done ? <InsuranceDeskHero waiting={rows.length} held={held} totalKobo={pending.reduce((t, c) => t + c.split.totalKobo, 0)} oldest={oldest} /> : null;
      })()}
      <nav className="ins2-seg" aria-label="Insurance status">
        <Link href="/insurance-desk" aria-current={!done ? "page" : undefined}>
          To process <span className="ins2-seg-n">{pendingCount}</span>
        </Link>
        <Link href="/insurance-desk?tab=done" aria-current={done ? "page" : undefined}>
          Confirmed
        </Link>
      </nav>
      {rows.length === 0 ? (
        <p className="card">{done ? "Nothing confirmed yet." : "Nothing waiting. Requests appear here as soon as they receive final approval."}</p>
      ) : (
        <div className="ins3-list">
          {rows.map((r) => {
            const ins = amounts.get(r.id);
            const status = done ? "done" : r.no_funds_at ? "held" : "todo";
            return (
              <DeskTile key={r.id} id={r.id} customer={r.customer_name ?? "Customer"} amountKobo={ins ?? 0} status={status} />
            );
          })}
        </div>
      )}
    </>
  );
}
