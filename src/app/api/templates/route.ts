import { NextResponse } from "next/server";
import { FixedWindowRateLimiter } from "../../../server/rate-limit";
import { configuredSessionSecret } from "../../../server/session";
import { templateRepository } from "../../../server/template-repository";
import { handleCreateTemplate, handleListTemplates } from "../../../server/templates-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024;
// 30 template changes per minute per agency user.
const changeRateLimiter = new FixedWindowRateLimiter(30, 60_000);

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListTemplates(templateRepository, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * POST /api/templates for adding a message template. Auth, tenant
 * scope, permission and approved fact validation live in
 * handleCreateTemplate. This route only enforces the body size limit
 * and JSON shape at the boundary.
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

  const result = await handleCreateTemplate(templateRepository, {
    body,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: changeRateLimiter,
  });

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) headers["Retry-After"] = String(result.retryAfterSeconds);
  return NextResponse.json(result.body, { status: result.status, headers });
}
