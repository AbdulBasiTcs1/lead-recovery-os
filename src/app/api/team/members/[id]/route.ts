import { NextResponse } from "next/server";
import { FixedWindowRateLimiter } from "../../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../../server/session";
import { handleChangeMemberRole, handleRemoveMember } from "../../../../../server/team-api";
import { teamDeps } from "../../../../../server/team-deps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024;
// 30 team changes per minute per agency user.
const changeRateLimiter = new FixedWindowRateLimiter(30, 60_000);

function respond(result: {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body: unknown;
}): NextResponse {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) headers["Retry-After"] = String(result.retryAfterSeconds);
  return NextResponse.json(result.body, { status: result.status, headers });
}

/** PATCH /api/team/members/:id: change role and client scope. Admin only. */
export async function PATCH(
  request: Request,
  context: { readonly params: Promise<{ readonly id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return NextResponse.json(
        { ok: false, error: { code: "payload_too_large", message: "Request body is too large." } },
        { status: 413, headers: { "Cache-Control": "no-store" } },
      );
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json(
      { ok: false, error: { code: "invalid_json", message: "Request body must be valid JSON." } },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  return respond(
    await handleChangeMemberRole(teamDeps(), {
      id,
      body,
      cookieHeader: request.headers.get("cookie"),
      sessionSecret: configuredSessionSecret(),
      rateLimiter: changeRateLimiter,
    }),
  );
}

/** DELETE /api/team/members/:id: remove a member. Admin only. */
export async function DELETE(
  request: Request,
  context: { readonly params: Promise<{ readonly id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  return respond(
    await handleRemoveMember(teamDeps(), {
      id,
      cookieHeader: request.headers.get("cookie"),
      sessionSecret: configuredSessionSecret(),
      rateLimiter: changeRateLimiter,
    }),
  );
}
