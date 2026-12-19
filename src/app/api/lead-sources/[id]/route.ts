import { NextResponse } from "next/server";
import { leadSourceRepository } from "../../../../server/lead-source-repository";
import { handleRevokeLeadSource } from "../../../../server/lead-sources-api";
import { FixedWindowRateLimiter } from "../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 20 lead source changes per minute per agency user, matching creation.
const changeRateLimiter = new FixedWindowRateLimiter(20, 60_000);

/**
 * DELETE /api/lead-sources/:id revokes that source webhook key.
 * Auth, tenant scope, permission and idempotency live in
 * handleRevokeLeadSource. No request body is read.
 */
export async function DELETE(
  request: Request,
  context: { readonly params: Promise<{ readonly id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const result = await handleRevokeLeadSource(leadSourceRepository, {
    id,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: changeRateLimiter,
  });
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}
