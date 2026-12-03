import { NextResponse } from "next/server";
import { requireUser } from "../../../_lib/auth";
import { db } from "@/server/db";
import { outstandingDocsReport, outstandingDocsXlsx, outstandingScope } from "@/server/domain/outstanding-docs";
import { auditOutsideTx } from "@/server/audit";
import { toCsv } from "@/lib/csv";
import { koboToNairaString } from "@/server/money";
import { lagosDate } from "@/server/time";

/** Excel (default) or CSV of the outstanding documents report, in the viewer's scope. No customer identifiers (BVN, NIN, account, phone). */
export async function GET(req: Request) {
  const { session, ctx } = await requireUser();
  const format = new URL(req.url).searchParams.get("format") === "csv" ? "csv" : "xlsx";
  const scope = await outstandingScope(db, session.staffId);
  const r = await outstandingDocsReport(db, scope, ctx.now);
  await auditOutsideTx(ctx, { action: "REPORT_EXPORT", details: { report: "OUTSTANDING_DOCUMENTS", format, rows: r.rows.length } });
  const name = `outstanding-documents-${lagosDate(ctx.now)}`;
  const common = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (format === "xlsx") {
    const label = scope.all ? (scope.regions ? `States: ${scope.regions.join(", ")}` : "Bank-wide") : "Requests initiated or supervised by the person exporting";
    const body = await outstandingDocsXlsx(r, ctx.now, label);
    return new NextResponse(new Uint8Array(body), {
      headers: { ...common, "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${name}.xlsx"` },
    });
  }
  const headers = ["Reference", "Customer", "Product", "Amount (NGN)", "Stage", "Days waiting", "Initiator", "Team", "Team Lead", "Unit Head", "State", "Outstanding items", "Outstanding", "Customer pack"];
  const rows = r.rows.map((x) => [x.ref, x.customer, x.product, koboToNairaString(x.amountKobo), x.stageLabel, x.daysWaiting, x.initiator, x.team, x.teamLead ?? "", x.unitHead ?? "", x.region ?? "", x.outstanding.length, x.outstanding.join("; "), x.customerPack ?? ""]);
  return new NextResponse(toCsv(headers, rows), { headers: { ...common, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
}
