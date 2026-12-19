import { NextResponse } from "next/server";
import { FixedWindowRateLimiter } from "../../../server/rate-limit";
import { configuredSessionSecret } from "../../../server/session";
import { handleCreateInvite, handleListTeam } from "../../../server/team-api";
import { teamDeps } from "../../../server/team-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024;
// 30 team changes per minute per agency user.
const changeRateLimiter = new FixedWindowRateLimiter(30, 60_000);

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** GET /api/team: members and pending invites for the session agency. */
export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListTeam(teamDeps(), {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * POST /api/team: create a one time invite. Admin only, tenant scope
 * from the session, token returned once and never stored in plain text.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return errorResponse(413, "payload_too_large", "Request body is too large.");
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return errorResponse(400, "invalid_json", "Request body must be valid JSON.");
  }
  const result = await handleCreateInvite(teamDeps(), {
    body,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: changeRateLimiter,
  });
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) headers["Retry-After"] = String(result.retryAfterSeconds);
  return NextResponse.json(result.body, { status: result.status, headers });
}
