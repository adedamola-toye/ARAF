/**
 * Statement PDF helpers for statement analysis.
 *
 * Periculum refuses a PDF whose page count is above the bank's subscription tier limit. Statements with many
 * pages (several months of daily transactions) were therefore rejected and held submissions came back to the RM.
 * ARAF splits an oversized statement into parts before submitting it and analyses every part; financial
 * intelligence merges the parts because they carry the same account. Each part after the first repeats the first
 * page of the statement so the bank, account name and account number remain readable in every part.
 *
 * Password-protected PDFs cannot be split here (pdf-lib does not decrypt them); they are still sent as-is so the
 * RM is asked for the password, or can replace/split them if they also exceed the page limit.
 */
import { PDFDocument } from "pdf-lib";

export interface PdfInfo {
  pages: number;
  encrypted: boolean;
}

/** Page count and encryption state of a stored statement, or null when the file is not a readable PDF. */
export async function inspectStatementPdf(data: Buffer): Promise<PdfInfo | null> {
  try {
    const doc = await PDFDocument.load(data, { updateMetadata: false, ignoreEncryption: true });
    return { pages: doc.getPageCount(), encrypted: doc.isEncrypted };
  } catch {
    return null;
  }
}

/** Zero-based page indices for each part. Returns null when the PDF is already within maxPages (or has one page). */
export function planStatementParts(pages: number, maxPages: number): number[][] | null {
  if (pages <= 1 || pages <= maxPages) return null;
  // A limit of one page (or less) cannot repeat the header page: send one page per part.
  if (maxPages <= 1) return Array.from({ length: pages }, (_, i) => [i]);
  // Keep page 0 in every part as the statement header; split the remaining pages evenly into maxPages-sized parts.
  const bodySize = maxPages - 1;
  const parts: number[][] = [];
  for (let start = 1; start < pages; start += bodySize) {
    const body: number[] = [];
    for (let p = start; p < Math.min(pages, start + bodySize); p++) body.push(p);
    parts.push([0, ...body]);
  }
  return parts;
}

/** Build one PDF for each planned part. Throws if the source is encrypted or cannot be copied. */
export async function splitStatementPdf(data: Buffer, plans: number[][]): Promise<Buffer[]> {
  const src = await PDFDocument.load(data, { updateMetadata: false, ignoreEncryption: true });
  if (src.isEncrypted) throw new Error("Encrypted PDFs cannot be split automatically.");
  const out: Buffer[] = [];
  for (const indices of plans) {
    const doc = await PDFDocument.create();
    const copied = await doc.copyPages(src, indices);
    for (const page of copied) doc.addPage(page);
    out.push(Buffer.from(await doc.save({ useObjectStreams: false })));
  }
  return out;
}
