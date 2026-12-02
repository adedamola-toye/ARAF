import { beforeEach, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { ctxFor } from "@/server/demo/scenario";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { buildDocumentPackage, documentCentre } from "@/server/domain/document-centre";
import { DOC_CATEGORIES } from "@/server/domain/documents";
import { DOCUMENT_FOLDERS, folderOf, mappedCategories } from "@/lib/document-folders";

async function vfCase() {
  await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING", (c) => {
    for (const r of Object.values(c.profiles)) {
      if (!r) continue;
      r.dsr.maxPercent = "30";
      r.minTenorMonths = 12;
      r.maxTenorMonths = 36;
    }
  }));
  return createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: 2_000_000_00, tenorMonths: 12, incomeBasisKobo: 10_000_000_00, proposedMonthlyKobo: 200_000_00 });
}

beforeEach(async () => {
  await resetDb();
});

describe("Document Centre", () => {
  it("every document category belongs to one of the thirteen folders", () => {
    expect(DOCUMENT_FOLDERS).toHaveLength(13);
    const unmapped = DOC_CATEGORIES.map((c) => c.code).filter((c) => !mappedCategories().includes(c));
    expect(unmapped).toEqual([]);
    expect(folderOf("SUPPLIER_INVOICE")).toBe("INVOICE_AGENCY");
    expect(folderOf("SOMETHING_NEW")).toBe("ORIGINATION");
  });

  it("organises a facility's documents into folders and packages them as an audited ZIP", async () => {
    const id = await vfCase();
    const folders = await documentCentre(db, id);
    const total = folders.reduce((n, f) => n + f.documents.length, 0);
    expect(total).toBe((await db.query("SELECT count(*)::int AS n FROM documents WHERE application_id = $1", [id])).rows[0].n);
    const pkg = await buildDocumentPackage(await ctxFor("rm.bola@altbank.ng"), id, { includeEarlier: false });
    const zip = await JSZip.loadAsync(pkg.data);
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    expect(names).toContain("MANIFEST.txt");
    expect(names.filter((n) => n !== "MANIFEST.txt").every((n) => /^\d\d-[A-Za-z-]+\//.test(n))).toBe(true);
    expect(pkg.files).toBe(names.length - 1);
    const a = (await db.query("SELECT details FROM audit_events WHERE action = 'DOCUMENTS_PACKAGE_DOWNLOADED' AND application_id = $1", [id])).rows;
    expect(a).toHaveLength(1);
    expect(a[0].details.files).toBe(pkg.files);
  });

  it("someone without access to the facility cannot download it, and the attempt is recorded", async () => {
    const id = await vfCase();
    await expect(buildDocumentPackage(await ctxFor("collections@altbank.ng"), id, { includeEarlier: false })).rejects.toThrow(/do not have access/);
    expect((await db.query("SELECT outcome FROM audit_events WHERE action = 'DOCUMENTS_PACKAGE_DOWNLOADED' AND application_id = $1", [id])).rows).toEqual([{ outcome: "DENIED" }]);
  });
});
