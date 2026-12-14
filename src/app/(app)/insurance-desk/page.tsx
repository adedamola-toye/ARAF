import Link from "next/link";
import { requireRole } from "../../_lib/auth";
import { db } from "@/server/db";
import { insuranceDeskQueue, insuranceInstruction, insuranceSettings } from "@/server/domain/insurance";
import { formatDuration, formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { InsuranceCard, InsuranceDeskHero } from "../requests/[id]/InsuranceCard";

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
  const cards = done ? [] : (await Promise.all(rows.map((r) => insuranceInstruction(db, r.id)))).filter((x): x is NonNullable<typeof x> => !!x);
  const now = Date.now();
  return (
    <>
      <PageHeader
        eyebrow="Work"
        title="Insurance desk"
        intro="Every request drops here the moment the Divisional Head gives final approval. Debit, transfer, upload the evidence and confirm. No money to debit? Step it down: it waits for the customer and resumes by itself when you confirm."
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
      {!done ? (
        rows.length === 0 ? (
          <p className="card">Nothing waiting. Requests appear here as soon as they receive final approval.</p>
        ) : (
          <div className="ins2-list">
            {rows.map((r) => {
              const ins = cards.find((c) => c.applicationId === r.id);
              return (
                <div key={r.id} id={`ins-${r.id}`} className="ins2-item">
                  <dl className="ins2-facts">
                    <div>
                      <dt>Request</dt>
                      <dd>
                        <Link href={`/requests/${r.id}`} className="mono">
                          {r.ref}
                        </Link>
                      </dd>
                    </div>
                    <div>
                      <dt>Product</dt>
                      <dd>{r.product_label ?? "WakeelBoost"}</dd>
                    </div>
                    <div>
                      <dt>RM</dt>
                      <dd>{r.rm_name ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>Approved</dt>
                      <dd>{formatLagos(r.queued_at)}</dd>
                    </div>
                    <div>
                      <dt>Waiting</dt>
                      <dd className="tnum">{formatDuration(now - new Date(r.queued_at).getTime())}</dd>
                    </div>
                  </dl>
                  {ins ? <InsuranceCard ins={ins} canConfirm /> : null}
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="table-wrap">
          <table className="data responsive">
            <caption className="sr-only">Confirmed insurance</caption>
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Customer</th>
                <th scope="col">Product</th>
                <th scope="col">Confirmed by</th>
                <th scope="col">Confirmed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label="Reference">
                    <Link href={`/requests/${r.id}`}>{r.ref}</Link>
                  </td>
                  <td data-label="Customer">{r.customer_name ?? "—"}</td>
                  <td data-label="Product">{r.product_label ?? "WakeelBoost"}</td>
                  <td data-label="Confirmed by">{r.confirmed_by ?? "—"}</td>
                  <td data-label="Confirmed">{r.confirmed_at ? formatLagos(r.confirmed_at) : "—"}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    Nothing confirmed yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
