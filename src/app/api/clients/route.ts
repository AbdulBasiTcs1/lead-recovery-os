import { NextResponse } from "next/server";
import { clientRepository } from "../../../server/client-repository";
import { handleCreateClient, handleListClients } from "../../../server/clients-api";
import { FixedWindowRateLimiter } from "../../../server/rate-limit";
import { configuredSessionSecret } from "../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024;
// 30 client changes per minute per agency user.
const createRateLimiter = new FixedWindowRateLimiter(30, 60_000);

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListClients(clientRepository, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * POST /api/clients for adding a client location. Auth, tenant scope,
 * permission and validation live in handleCreateClient. This route
 * only enforces the body size limit and JSON shape at the boundary.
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

  const result = await handleCreateClient(clientRepository, {
    body,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: createRateLimiter,
  });

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}
