import { NextResponse } from "next/server";
import { clientRepository } from "../../../server/client-repository";
import { leadSourceRepository } from "../../../server/lead-source-repository";
import {
  handleCreateLeadSource,
  handleListLeadSources,
  type LeadSourcesApiResult,
} from "../../../server/lead-sources-api";
import { FixedWindowRateLimiter } from "../../../server/rate-limit";
import { configuredSessionSecret } from "../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024;
// 20 lead source changes per minute per agency user. Creation returns
// a live webhook credential, so it stays tighter than client changes.
const changeRateLimiter = new FixedWindowRateLimiter(20, 60_000);

function respond(result: LeadSourcesApiResult): NextResponse {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}

export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListLeadSources(leadSourceRepository, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return respond(result);
}

/**
 * POST /api/lead-sources creates a per client webhook source. Auth,
 * tenant scope, permission and validation live in
 * handleCreateLeadSource. This route only enforces the body size
 * limit and JSON shape at the boundary. The response contains the
 * full API key once, so it is always no-store.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return respond({
        status: 413,
        body: { ok: false, error: { code: "payload_too_large", message: "Request body is too large." } },
      });
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return respond({
      status: 400,
      body: { ok: false, error: { code: "invalid_json", message: "Request body must be valid JSON." } },
    });
  }

  const result = await handleCreateLeadSource(leadSourceRepository, clientRepository, {
    body,
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: changeRateLimiter,
  });
  return respond(result);
}
