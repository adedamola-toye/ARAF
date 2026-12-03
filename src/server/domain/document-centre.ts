/**
 * Document Centre (ARAF 2.0, Phase 0): every document on a facility, organised into folders, with versions, and
 * an authorised ZIP of the whole facility. Nothing is ever overwritten: a replaced document stays as an earlier
 * version. Access is checked on the server for every request and every package download is audited with the
 * list of files it contained.
 */
import JSZip from "jszip";
import type { Db } from "../db";
import { db } from "../db";
import type { Ctx } from "../context";
import { auditOutsideTx } from "../audit";
import { forbidden, invalid, notFound } from "../errors";
import { objectStore } from "../storage";
import { caseAccess, holdsRole } from "./access";
import { inCadWorkspace } from "./cad";
import { CATEGORY_LABEL, sanitizeFilename } from "./documents";
import { DOCUMENT_FOLDERS, folderOf, type FolderCode } from "@/lib/document-folders";

export interface CentreDoc {
  id: string;
  category: string;
  categoryLabel: string;
  filename: string;
  versionNo: number;
  sizeBytes: number | null;
  mimeType: string | null;
  uploadedAt: Date;
  uploadedBy: string | null;
  scanStatus: string;
  generated: boolean;
  current: boolean;
  purged: boolean;
}

export interface CentreFolder {
  code: FolderCode;
  label: string;
  documents: CentreDoc[];
}

export async function documentCentre(q: Db, applicationId: string): Promise<CentreFolder[]> {
  const rows = (
    await q.query<{ id: string; category: string; filename: string; version_no: number; size_bytes: string | null; mime_type: string | null; uploaded_at: Date; uploader: string | null; scan_status: string; generated: boolean | null; superseded_at: Date | null; purged_at: Date | null }>(
      `SELECT d.id, d.category, d.filename, d.version_no, d.size_bytes, d.mime_type, d.uploaded_at, s.full_name AS uploader, d.scan_status,
              d.generated, d.superseded_at, d.purged_at
         FROM documents d LEFT JOIN staff s ON s.id = d.uploaded_by
        WHERE d.application_id = $1
        ORDER BY d.category, d.uploaded_at DESC, d.version_no DESC`,
      [applicationId],
    )
  ).rows;
  const by = new Map<FolderCode, CentreDoc[]>();
  for (const r of rows) {
    const f = folderOf(r.category);
    by.set(f, [
      ...(by.get(f) ?? []),
      {
        id: r.id,
        category: r.category,
        categoryLabel: CATEGORY_LABEL[r.category] ?? r.category,
        filename: r.filename,
        versionNo: r.version_no,
        sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
        mimeType: r.mime_type,
        uploadedAt: r.uploaded_at,
        uploadedBy: r.uploader,
        scanStatus: r.scan_status,
        generated: !!r.generated,
        current: !r.superseded_at,
        purged: !!r.purged_at,
      },
    ]);
  }
  return DOCUMENT_FOLDERS.map((f) => ({ code: f.code, label: f.label, documents: by.get(f.code) ?? [] }));
}

type ZipDoc = { id: string; category: string; filename: string; version_no: number; storage_key: string; scan_status: string; superseded_at: Date | null; purged_at: Date | null; sha256: string | null };

/**
 * Adds one facility's documents to `zip` under `prefix` (empty for a single-facility package): a numbered folder per
 * Document Centre folder, current versions at the top level of each folder and, when asked, earlier versions under
 * "earlier-versions". Quarantined, rejected and purged files are left out and listed in `manifest`.
 */
async function addFacilityDocuments(zip: JSZip, prefix: string, applicationId: string, includeEarlier: boolean, manifest: string[]) {
  const docs = (
    await db.query<ZipDoc>("SELECT id, category, filename, version_no, storage_key, scan_status, superseded_at, purged_at, sha256 FROM documents WHERE application_id = $1 ORDER BY uploaded_at, version_no", [applicationId])
  ).rows;
  const included: { id: string; version: number }[] = [];
  const used = new Set<string>();
  const unique = (path: string) => {
    let p = path;
    for (let n = 2; used.has(p); n++) p = path.replace(/(\.[^./]+)?$/, `-${n}$1`);
    used.add(p);
    return p;
  };
  for (const d of docs) {
    const folder = folderOf(d.category);
    const idx = DOCUMENT_FOLDERS.findIndex((f) => f.code === folder) + 1;
    const dir = `${prefix}${String(idx).padStart(2, "0")}-${DOCUMENT_FOLDERS[idx - 1].label.replace(/[^A-Za-z0-9]+/g, "-")}`;
    const name = sanitizeFilename(d.filename).replace(/\s+/g, "_");
    const label = `${CATEGORY_LABEL[d.category] ?? d.category} v${d.version_no}`;
    if (d.superseded_at && !includeEarlier) continue;
    if (d.purged_at || d.scan_status !== "CLEAN") {
      manifest.push(`NOT INCLUDED  ${dir}/${name}  (${label}): ${d.purged_at ? "purged under the retention policy" : d.scan_status === "REJECTED" ? "failed the malware scan" : "still being scanned"}`);
      continue;
    }
    const path = unique(d.superseded_at ? `${dir}/earlier-versions/v${d.version_no}-${name}` : `${dir}/${name}`);
    zip.file(path, await objectStore().get(d.storage_key));
    included.push({ id: d.id, version: d.version_no });
    manifest.push(`${path}  (${label})${d.sha256 ? `  sha256 ${d.sha256}` : ""}`);
  }
  return included;
}

const safeRefOf = (ref: string) => ref.replace(/[^A-Za-z0-9-]/g, "");

/**
 * Who may download a facility's documents: anyone with case access, and disbursement officers for the facilities
 * in the CAD workspace (the ones the Disbursements page lists).
 */
async function packageAccess(staffId: string, applicationId: string) {
  const access = await caseAccess(db, staffId, applicationId);
  if (await inCadWorkspace(db, staffId, applicationId)) access.capacities.push("CAD_WORKSPACE");
  return { ok: access.canView || access.capacities.includes("CAD_WORKSPACE"), capacities: access.capacities };
}

/** The facility's documents as one ZIP (see addFacilityDocuments). Access is checked and the download audited. */
export async function buildDocumentPackage(ctx: Ctx, applicationId: string, opts: { includeEarlier: boolean }) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  const app = (await db.query<{ ref: string; customer_name: string | null }>("SELECT ref, customer_name FROM applications WHERE id = $1", [applicationId])).rows[0];
  if (!app) throw notFound();
  const access = await packageAccess(actor.staffId, applicationId);
  if (!access.ok) {
    await auditOutsideTx(ctx, { action: "DOCUMENTS_PACKAGE_DOWNLOADED", outcome: "DENIED", applicationId });
    throw forbidden("You do not have access to documents on this request.");
  }
  const zip = new JSZip();
  const manifest: string[] = [`Facility ${app.ref}${app.customer_name ? ` — ${app.customer_name}` : ""}`, `Prepared ${ctx.now.toISOString()} for ${actor.email}`, ""];
  const included = await addFacilityDocuments(zip, "", applicationId, opts.includeEarlier, manifest);
  zip.file("MANIFEST.txt", manifest.join("\r\n"));
  const data = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await auditOutsideTx(ctx, { action: "DOCUMENTS_PACKAGE_DOWNLOADED", applicationId, details: { files: included.length, includeEarlier: opts.includeEarlier, documents: included.slice(0, 200), capacities: access.capacities } });
  return { filename: `${safeRefOf(app.ref)}-documents.zip`, data, files: included.length };
}

/** Most facilities in one bulk download (keeps the ZIP a sensible size). */
export const BULK_PACKAGE_LIMIT = 25;
const BULK_PACKAGE_ROLES = ["DISBURSEMENT_OFFICER_1", "DISBURSEMENT_OFFICER_2", "SUPER_ADMIN"] as const;

/**
 * Disbursement officers: the current documents of several facilities in one ZIP, a folder per facility
 * ("<ref>-<customer>/01-.../file") and one MANIFEST.txt. Only DO1, DO2 and Super Admin may use it. Access to each
 * facility is checked separately and each facility's download is audited on that facility; a refused facility is
 * audited as DENIED and listed in the manifest, never included.
 */
export async function buildBulkDocumentPackage(ctx: Ctx, applicationIds: string[]) {
  const actor = ctx.actor;
  if (!actor) throw forbidden();
  let allowed = false;
  for (const r of BULK_PACKAGE_ROLES) if (await holdsRole(db, actor.staffId, r)) allowed = true;
  if (!allowed) throw forbidden("Bulk document downloads are for disbursement officers.");
  const ids = [...new Set(applicationIds)];
  if (!ids.length) throw invalid("Select at least one facility.");
  if (ids.length > BULK_PACKAGE_LIMIT) throw invalid(`Select at most ${BULK_PACKAGE_LIMIT} facilities per download.`);
  const apps = (await db.query<{ id: string; ref: string; customer_name: string | null }>("SELECT id, ref, customer_name FROM applications WHERE id = ANY($1::uuid[]) ORDER BY ref", [ids])).rows;
  if (!apps.length) throw notFound();
  const zip = new JSZip();
  const manifest: string[] = [`Documents for ${apps.length} facilit${apps.length === 1 ? "y" : "ies"}`, `Prepared ${ctx.now.toISOString()} for ${actor.email}`, ""];
  let files = 0;
  let packed = 0;
  for (const app of apps) {
    const customer = (app.customer_name ?? "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
    const folder = `${safeRefOf(app.ref)}${customer ? `-${customer}` : ""}`;
    manifest.push(`== ${app.ref}${app.customer_name ? ` — ${app.customer_name}` : ""}`);
    const access = await packageAccess(actor.staffId, app.id);
    if (!access.ok) {
      await auditOutsideTx(ctx, { action: "DOCUMENTS_PACKAGE_DOWNLOADED", outcome: "DENIED", applicationId: app.id, details: { bulk: true } });
      manifest.push("NOT INCLUDED: you do not have access to documents on this facility.", "");
      continue;
    }
    const included = await addFacilityDocuments(zip, `${folder}/`, app.id, false, manifest);
    if (!included.length) manifest.push("(no documents ready to include)");
    manifest.push("");
    files += included.length;
    packed++;
    await auditOutsideTx(ctx, { action: "DOCUMENTS_PACKAGE_DOWNLOADED", applicationId: app.id, details: { bulk: true, facilities: apps.length, files: included.length, includeEarlier: false, documents: included.slice(0, 200), capacities: access.capacities } });
  }
  if (!packed) throw forbidden("You do not have access to documents on the selected facilities.");
  zip.file("MANIFEST.txt", manifest.join("\r\n"));
  const data = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { filename: `disbursement-documents-${ctx.now.toISOString().slice(0, 10)}-${packed}-facilities.zip`, data, files, facilities: packed };
}
