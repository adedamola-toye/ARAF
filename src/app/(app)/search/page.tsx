import Link from "next/link";
import { Search } from "lucide-react";
import { requireUser } from "../../_lib/auth";
import { db } from "@/server/db";
import { searchRequests } from "@/server/domain/search";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { StageChip } from "@/components/Status";
import type { Stage } from "@/server/domain/stages";

export const metadata = { title: "Search" };

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { session } = await requireUser();
  const q = String((await searchParams).q ?? "").trim();
  const hits = await searchRequests(db, session.staffId, q);
  return (
    <>
      <PageHeader eyebrow="Search" title={q ? `Results for “${q}”` : "Find a request"} intro="Search by request reference or customer name. Only requests you can open are shown." />
      <form action="/search" role="search" className="card row" style={{ gap: 8, marginBottom: 16, padding: 12 }}>
        <label htmlFor="sq" className="sr-only">Reference or customer name</label>
        <input id="sq" name="q" type="search" defaultValue={q} minLength={2} placeholder="e.g. ARAF-2026-001121 or Amina" style={{ flex: 1 }} autoFocus={!q} />
        <button className="btn"><Search className="icon" aria-hidden="true" />Search</button>
      </form>
      {q.length > 0 && q.length < 2 && <p className="muted">Type at least 2 characters.</p>}
      {q.length >= 2 && !hits.length && <div className="card empty">Nothing found that you can open. Check the reference, or ask the request&apos;s owner to share it.</div>}
      {hits.length > 0 && (
        <ul className="hit-list">
          {hits.map((h) => (
            <li key={h.id}>
              <Link href={`/requests/${h.id}`} className="hit">
                <span className="who">
                  <b className="tnum">{h.ref}</b>
                  {h.legacy_ref && h.legacy_ref !== h.ref && <span className="badge badge-blue">Legacy import · original ref {h.legacy_ref}</span>}
                  <span>{h.customer_name ?? "Customer not entered yet"}{h.product_label ? ` · ${h.product_label}` : ""}</span>
                </span>
                <StageChip stage={h.stage as Stage} />
                <span className="amt tnum">{h.requested_amount_kobo ? formatKobo(Number(h.requested_amount_kobo)) : ""}</span>
                <span className="small muted when">Updated {formatLagos(h.updated_at)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
