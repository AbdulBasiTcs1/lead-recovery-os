import { NextResponse } from "next/server";
import { buildHealthReport } from "../../../server/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health is the deployment liveness and configuration check.
 * It needs no session and returns booleans and fixed labels only, so
 * it never leaks a secret value, a user or customer data. The HTTP
 * status stays 200 while the process can answer; read the body's
 * status and readyForRealCustomerData fields for readiness. See
 * docs/deployment.md.
 */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json(buildHealthReport(), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
