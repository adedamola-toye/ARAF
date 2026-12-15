import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { indicinaSettingsView } from "@/server/integrations/indicina/settings";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { IndicinaCredentialsForm, IndicinaTestSignIn } from "./Forms";

export const metadata = { title: "Business checks (Indicina)" };
export const dynamic = "force-dynamic";

/** Super Admin: Indicina connection (the secret is write-only), a free sign-in test, and 30 days of check usage. */
export default async function IndicinaSettingsPage() {
  await requireSuperAdmin();
  const v = await indicinaSettingsView(db);
  const s = v.saved;
  const n = (x: number) => x.toLocaleString("en-NG");
  const since = "now() - interval '30 days'";
  const checks = (await db.query<{ check_type: string; status: string; n: string }>(`SELECT check_type, status, count(*) AS n FROM business_checks WHERE created_at > ${since} GROUP BY 1, 2`)).rows;
  const calls = (await db.query<{ outcome: string; billable: boolean; source: string; n: string }>(`SELECT outcome, billable, source, count(*) AS n FROM indicina_api_calls WHERE created_at > ${since} GROUP BY 1, 2, 3`)).rows;
  const last = (await db.query<{ ok: Date | null; bad: Date | null }>(`SELECT max(created_at) FILTER (WHERE outcome = 'SUCCESS') AS ok, max(created_at) FILTER (WHERE outcome <> 'SUCCESS') AS bad FROM indicina_api_calls`)).rows[0];
  const categories = (await db.query<{ error_category: string; n: string }>(`SELECT error_category, count(*) AS n FROM business_checks WHERE created_at > ${since} AND error_category IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`)).rows;
  const sum = (f: (r: (typeof calls)[number]) => boolean) => calls.filter(f).reduce((t, r) => t + Number(r.n), 0);
  const LABEL: Record<string, string> = { CAC: "CAC", TIN: "TIN", BVN_IDENTITY: "BVN identity", CREDIT_BUREAU: "Credit bureau" };
  return (
    <>
      <PageHeader
        crumbs={[{ href: "/admin", label: "Administration" }, { href: "/admin/configuration", label: "Configuration centre" }, { label: "Business checks (Indicina)" }]}
        eyebrow="Administration · Integrations"
        title="Business checks (Indicina)"
        intro="When a business request is submitted, ARAF checks the company at CAC, its TIN, and the BVN identity and credit bureau record of the proprietor or each director, through Indicina. The results inform the credit decision; they never decide it. Credentials come from the bank's Decide dashboard. The secret is stored encrypted and never displayed again."
      />
      <div className="grid-2" style={{ alignItems: "start" }}>
        <section className="card stack" aria-labelledby="h-cred">
          <h2 id="h-cred" style={{ margin: 0 }}>
            Connection
          </h2>
          <IndicinaCredentialsForm v={{ clientId: s?.client_id ?? "", baseUrl: s?.base_url ?? v.defaults.baseUrl, spoolApplicationId: s?.app_ref ?? "", hasSecret: !!s }} />
        </section>
        <div className="stack">
          <section className="card stack" aria-labelledby="h-status">
            <h2 id="h-status" style={{ margin: 0 }}>
              Status
            </h2>
            <table className="kv">
              <tbody>
                <tr>
                  <th>Credentials</th>
                  <td>
                    {s ? (
                      <>
                        Saved {formatLagos(s.updated_at)}
                        {s.updated_by_name ? ` by ${s.updated_by_name}` : ""}
                      </>
                    ) : v.environmentHasCredentials ? (
                      "From the server environment"
                    ) : (
                      <span className="err">Not set</span>
                    )}
                  </td>
                </tr>
                <tr>
                  <th>Last sign-in test</th>
                  <td>
                    {s?.last_test_at ? (
                      <>
                        <span className={`badge ${s.last_test_ok ? "badge-green" : "badge-red"}`}>{s.last_test_ok ? "Signed in" : "Failed"}</span> {formatLagos(s.last_test_at)}
                        <div className="small">{s.last_test_message}</div>
                      </>
                    ) : (
                      "Not tested"
                    )}
                  </td>
                </tr>
                <tr>
                  <th>Business checks</th>
                  <td>{v.enabled ? (v.mode === "fixture" ? "On (labelled test data)" : "On") : "Off: switched on by the server setting INDICINA_ENABLED after the bank's approvals and a data-sharing agreement"}</td>
                </tr>
                <tr>
                  <th>Last successful call</th>
                  <td>{last?.ok ? formatLagos(last.ok) : "None yet"}</td>
                </tr>
                <tr>
                  <th>Last unsuccessful call</th>
                  <td>{last?.bad ? formatLagos(last.bad) : "None"}</td>
                </tr>
              </tbody>
            </table>
            <IndicinaTestSignIn disabled={!s && !v.environmentHasCredentials} />
          </section>
          <section className="card stack" aria-labelledby="h-use">
            <h2 id="h-use" style={{ margin: 0 }}>
              Usage (30 days)
            </h2>
            <table className="kv">
              <tbody>
                {(["CAC", "TIN", "BVN_IDENTITY", "CREDIT_BUREAU"] as const).map((t) => {
                  const rows = checks.filter((c) => c.check_type === t);
                  return (
                    <tr key={t}>
                      <th>{LABEL[t]}</th>
                      <td>{rows.length ? rows.map((r) => `${r.status.charAt(0) + r.status.slice(1).toLowerCase().replace(/_/g, " ")} ${n(Number(r.n))}`).join(" · ") : "None"}</td>
                    </tr>
                  );
                })}
                <tr>
                  <th>Checks charged</th>
                  <td>{n(sum((r) => r.billable && r.outcome === "SUCCESS"))}</td>
                </tr>
                <tr>
                  <th>API calls</th>
                  <td>
                    {n(sum((r) => r.outcome === "SUCCESS"))} successful · {n(sum((r) => r.outcome === "RETRY"))} retried · {n(sum((r) => r.outcome === "REJECTED" || r.outcome === "FAILED"))} refused or failed
                  </td>
                </tr>
                <tr>
                  <th>Problems</th>
                  <td>{categories.length ? categories.map((c) => `${c.error_category} ${n(Number(c.n))}`).join(" · ") : "None"}</td>
                </tr>
                {calls.some((r) => r.source === "FIXTURE") && (
                  <tr>
                    <th>Test data</th>
                    <td>{n(sum((r) => r.source === "FIXTURE"))} calls used the labelled simulated service</td>
                  </tr>
                )}
                <tr>
                  <th>Charges</th>
                  <td className="muted">Not shown: Indicina&apos;s pricing has not been confirmed in ARAF.</td>
                </tr>
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </>
  );
}
