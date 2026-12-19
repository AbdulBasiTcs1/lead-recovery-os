import { NextResponse } from "next/server";
import { handleListAuditEvents } from "../../../server/audit-api";
import { auditRepository } from "../../../server/audit-repository";
import { configuredSessionSecret } from "../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/audit lists audit events for the session agency, newest
 * first. Auth, permission, tenant scope and limit validation live in
 * handleListAuditEvents. This route only passes the query string.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListAuditEvents(auditRepository, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    searchParams: new URL(request.url).searchParams,
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
