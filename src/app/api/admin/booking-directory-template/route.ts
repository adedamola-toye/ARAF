import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "../../../_lib/auth";
import { BRANCH_TEMPLATE_CSV, STAFF_ATTRIBUTION_TEMPLATE_CSV } from "@/server/domain/booking-directory";

export async function GET(req: NextRequest) {
  await requireRole(["SUPER_ADMIN"]);
  const staff = req.nextUrl.searchParams.get("kind") === "staff";
  return new NextResponse("﻿" + (staff ? STAFF_ATTRIBUTION_TEMPLATE_CSV : BRANCH_TEMPLATE_CSV), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${staff ? "staff-dao-branches" : "branches"}-template.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
