import { NextResponse } from "next/server";
import { leadRepository } from "../../../server/lead-repository";
import { ruleRepository } from "../../../server/rule-repository";
import { handleCreateLead, handleListLeads } from "../../../server/leads-api";
import { FixedWindowRateLimiter } from "../../../server/rate-limit";
import { configuredSessionSecret } from "../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 8 * 1024;
// 60 manual leads per minute per agency user. Generous for a human
// working a queue, tight enough to stop a runaway script.
const createRateLimiter = new FixedWindowRateLimiter(60, 60_000);

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListLeads(leadRepository, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * POST /api/leads for manual lead creation by a signed in operator.
 * Auth, tenant scope, permission and validation live in
 * handleCreateLead. This route only enforces the body size limit and
 * JSON shape at the HTTP boundary, and passes the optional
 * Idempotency-Key header through.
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

  const result = await handleCreateLead(leadRepository, {
    body,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    idempotencyKey: request.headers.get("idempotency-key"),
    rateLimiter: createRateLimiter,
    rules: ruleRepository,
  });

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}
