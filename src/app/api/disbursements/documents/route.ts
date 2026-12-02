import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { baseCtx } from "../../../_lib/auth";
import { lookupSession, SESSION_COOKIE } from "@/server/auth/session";
import { buildBulkDocumentPackage } from "@/server/domain/document-centre";
import { DomainError } from "@/server/errors";

/**
 * Disbursement officers: the documents of the selected facilities (?ids=…&ids=…) as one ZIP, a folder per
 * facility. Live session, role and per-facility access are checked on the server; each facility is audited.
 */
export async function GET(req: NextRequest) {
  const ids = req.nextUrl.searchParams
    .getAll("ids")
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  if (ids.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) return new NextResponse("Not found.", { status: 404 });
  const ctx = await baseCtx();
  const r = await lookupSession((await cookies()).get(SESSION_COOKIE)?.value, ctx, { touch: true });
  if (r.status !== "ok") return new NextResponse("Session expired. Sign in again.", { status: 401 });
  const s = r.session;
  ctx.actor = {
    staffId: s.staffId,
    email: s.email,
    name: s.fullName,
    sessionId: s.sessionId,
    activeRole: s.activeRole,
  };
  try {
    const pkg = await buildBulkDocumentPackage(ctx, ids);
    return new NextResponse(new Uint8Array(pkg.data), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${pkg.filename}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof DomainError)
      return new NextResponse(e.message, {
        status: e.code === "NOT_FOUND" ? 404 : e.code === "VALIDATION" ? 400 : 403,
      });
    throw e;
  }
}
