import Link from "next/link";
import { Download } from "lucide-react";
import { requireSuperAdmin } from "../guard";
import { db } from "@/server/db";
import { directoryCounts, recentDirectoryImports } from "@/server/domain/booking-directory";
import { isEnabled } from "@/server/domain/switches";
import { formatLagos } from "@/server/time";
import { PageHeader } from "@/components/PageHeader";
import { DirectoryFileForm } from "./DirectoryFileForm";

export const metadata = { title: "Booking directories" };

export default async function BookingDirectories() {
  await requireSuperAdmin();
  const [c, recent, required] = await Promise.all([directoryCounts(db), recentDirectoryImports(db), isEnabled(db, "BOOKING_ATTRIBUTION_REQUIRED")]);
  const branches = (await db.query<{ code: string; name: string; region: string | null; state: string | null; active: boolean; staff: number }>(
    "SELECT b.code, b.name, b.region, b.state, b.active, (SELECT count(*) FROM staff_branches sb WHERE sb.branch_code = b.code)::int AS staff FROM branches b ORDER BY b.active DESC, b.name LIMIT 500",
  )).rows;
  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Booking directories"
        intro="Branch Codes and each officer's DAO Code and branches, used to attribute every facility for Core Banking booking. Codes are kept exactly as written, including leading zeros."
      />
      <div className="metric-grid" style={{ marginBottom: 16 }}>
        <div className="metric"><div className="k">Branches</div><div className="v">{c.active_branches} <span className="small muted">of {c.branches}</span></div></div>
        <div className="metric"><div className="k">Staff with DAO Code</div><div className="v">{c.staff_with_dao}</div></div>
        <div className="metric"><div className="k">Staff with branches</div><div className="v">{c.staff_with_branch}</div></div>
        <div className="metric">
          <div className="k">Directory required at submission</div>
          <div className="v" style={{ fontSize: "1rem" }}>
            {required ? "On" : "Off"} · <Link href="/admin/feature-controls">Change</Link>
          </div>
        </div>
      </div>
      <div className="grid-2" style={{ alignItems: "start", marginBottom: 16 }}>
        <section className="card" aria-labelledby="h-br">
          <div className="card-head">
            <h2 id="h-br">1. Branches</h2>
            <a className="btn btn-sm" href="/api/admin/booking-directory-template?kind=branches"><Download className="icon" aria-hidden="true" /> Template</a>
          </div>
          <DirectoryFileForm kind="branches" hint="Columns: Branch code and Branch name (required); Region, State and Active (yes/no) optional. In Excel, format the code column as Text so leading zeros are kept." />
        </section>
        <section className="card" aria-labelledby="h-st">
          <div className="card-head">
            <h2 id="h-st">2. Staff DAO Codes and branches</h2>
            <a className="btn btn-sm" href="/api/admin/booking-directory-template?kind=staff"><Download className="icon" aria-hidden="true" /> Template</a>
          </div>
          <DirectoryFileForm kind="staff" hint="Columns: Email (required), DAO code, Branch codes (separate several with ;) and Default branch. Staff must already be provisioned; load branches first. A blank cell leaves that value unchanged." />
        </section>
      </div>
      <section className="card" aria-labelledby="h-list" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2 id="h-list">Branches ({branches.length})</h2></div>
        {branches.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Code</th><th>Name</th><th>Region</th><th>State</th><th>Staff</th><th>Status</th></tr></thead>
              <tbody>
                {branches.map((b) => (
                  <tr key={b.code}>
                    <td className="mono">{b.code}</td><td>{b.name}</td><td>{b.region ?? "—"}</td><td>{b.state ?? "—"}</td><td className="tnum">{b.staff}</td>
                    <td><span className={`badge ${b.active ? "badge-green" : ""}`}>{b.active ? "Active" : "Closed"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No branches loaded yet. Until they are, requests record the DAO Code only.</p>
        )}
      </section>
      <section className="card" aria-labelledby="h-imp">
        <div className="card-head"><h2 id="h-imp">Recent imports</h2></div>
        {recent.length ? (
          <ul className="small" style={{ margin: 0 }}>
            {recent.map((r) => (
              <li key={`${r.kind}-${r.imported_at.toISOString()}`}>
                {formatLagos(r.imported_at)} · {r.kind === "BRANCHES" ? "Branches" : "Staff attribution"} · {r.filename} · {r.counts.created ?? 0} added, {r.counts.updated ?? 0} updated · {r.by}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">No imports yet.</p>
        )}
      </section>
    </>
  );
}
