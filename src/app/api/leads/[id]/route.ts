import { NextResponse } from "next/server";
import { leadRepository } from "../../../../server/lead-repository";
import { handleUpdateLeadStatus } from "../../../../server/leads-api";
import { FixedWindowRateLimiter } from "../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024;
// 120 status updates per minute per agency user. Generous for a human
// working a queue, tight enough to stop a runaway script.
const updateRateLimiter = new FixedWindowRateLimiter(120, 60_000);

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * PATCH /api/leads/:id with { "status": "replied" | "booked" | "lost"
 * | "opted_out" }. Auth, tenant scope, permission and transition rules
 * live in handleUpdateLeadStatus. This route only enforces the body
 * size limit and JSON shape at the HTTP boundary.
 */
export async function PATCH(
  request: Request,
  context: { readonly params: Promise<{ readonly id: string }> },
): Promise<NextResponse> {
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

  const { id } = await context.params;
  const result = await handleUpdateLeadStatus(leadRepository, {
    leadId: id,
    body,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: updateRateLimiter,
  });

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}
