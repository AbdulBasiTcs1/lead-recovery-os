import { NextResponse } from "next/server";
import { FixedWindowRateLimiter } from "../../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../../server/session";
import { handleRevokeInvite } from "../../../../../server/team-api";
import { teamDeps } from "../../../../../server/team-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 30 team changes per minute per agency user.
const changeRateLimiter = new FixedWindowRateLimiter(30, 60_000);

/** DELETE /api/team/invites/:id. Admin only, session agency only. */
export async function DELETE(
  request: Request,
  context: { readonly params: Promise<{ readonly id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const result = await handleRevokeInvite(teamDeps(), {
    id,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: changeRateLimiter,
  });
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) headers["Retry-After"] = String(result.retryAfterSeconds);
  return NextResponse.json(result.body, { status: result.status, headers });
}
