import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { insuranceDeskQueue, insuranceSettings, insuranceSplit } from "@/server/domain/insurance";
import { formatKobo } from "@/server/money";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { InsuranceSettingsForm } from "./Form";

export const metadata = { title: "Insurance settings" };
export const dynamic = "force-dynamic";

const pct = (bp: number) => String(bp / 100);

export default async function InsuranceSettingsPage() {
  await requireSuperAdmin();
  const s = await insuranceSettings(db);
  if (!s) return <p className="card">Insurance settings are not available. Run the latest database migrations.</p>;
  const by = s.updated_by ? (await db.query<{ full_name: string }>("SELECT full_name FROM staff WHERE id = $1", [s.updated_by])).rows[0]?.full_name : null;
  const ex = insuranceSplit(1_000_000_000, s);
  const pending = (await insuranceDeskQueue(db)).length;
  const officers = Number((await db.query<{ n: string }>("SELECT count(DISTINCT ra.staff_id) AS n FROM role_assignments ra JOIN staff s ON s.id = ra.staff_id WHERE ra.role = 'INSURANCE_DESK_OFFICER' AND ra.active AND s.status = 'ACTIVE'")).rows[0].n);
  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Insurance settings"
        intro="The Takaful insurance instruction the Insurance desk works after final approval: how much is debited from the customer's AltBank account, where it goes, and the narration. ARAF does not move money: the Insurance Desk Officer arranges the transactions, uploads the evidence and confirms. RMs only tell the customer to fund their AltBank account."
      />
      <section className="card" aria-labelledby="ins-ex" style={{ marginBottom: "var(--space-5)" }}>
        <h2 id="ins-ex">How it reads now</h2>
        <p className="small muted" style={{ marginTop: 0 }}>
          Example for an approved amount of {formatKobo(1_000_000_000)}. {s.enabled ? `${pending} request${pending === 1 ? "" : "s"} waiting on the Insurance desk; ${officers ? `${officers} Insurance Desk Officer${officers === 1 ? "" : "s"} assigned.` : "No Insurance Desk Officer assigned yet, so the Super Admin receives the insurance prompts and treats them. Assign the role in Administration → Staff."}` : "The instruction is switched off."}
        </p>
        <p className="small muted" style={{ marginTop: 0 }}>
          Every live request that has reached offer preparation and still awaits its Takaful insurance confirmation appears on the Insurance desk, including requests that reached offer preparation before {formatLagos(s.desk_start_at)} (Lagos) or were reworked after a correction.
        </p>
        <ol className="small" style={{ margin: 0, paddingLeft: 20, lineHeight: 1.6 }}>
          <li>Debit {formatKobo(ex.totalKobo)} ({pct(s.total_bp)}%) from the customer&apos;s AltBank account and credit {s.collections_account_no} – {s.collections_account_name}.</li>
          <li>Transfer {formatKobo(ex.partnerKobo)} ({pct(s.partner_bp)}%) to {s.partner_account_name}, {s.partner_bank}, {s.partner_account_no}.</li>
          <li>Transfer the remaining balance of {formatKobo(ex.remainderKobo)} ({pct(s.total_bp - s.partner_bp)}%) to {s.remainder_account_no} (Mandatory).</li>
        </ol>
        <p className="small" style={{ margin: "8px 0 0" }}>
          Narration: <span className="mono">{s.narration_prefix} [customer name]</span>
        </p>
        {s.updated_at && (
          <p className="small muted" style={{ margin: "8px 0 0" }}>
            Last changed {formatLagos(s.updated_at)}
            {by ? ` by ${by}` : ""}.
          </p>
        )}
      </section>
      <section className="card" aria-labelledby="ins-f">
        <h2 id="ins-f">Change the settings</h2>
        <InsuranceSettingsForm
          enabled={s.enabled}
          v={{
            totalPercent: pct(s.total_bp),
            partnerPercent: pct(s.partner_bp),
            collectionsAccountNo: s.collections_account_no,
            collectionsAccountName: s.collections_account_name,
            partnerAccountName: s.partner_account_name,
            partnerBank: s.partner_bank,
            partnerAccountNo: s.partner_account_no,
            remainderAccountNo: s.remainder_account_no,
            narrationPrefix: s.narration_prefix,
          }}
        />
      </section>
    </>
  );
}
