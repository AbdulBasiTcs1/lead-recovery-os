import { NextResponse } from "next/server";
import { leadRepository } from "../../../../server/lead-repository";
import { notificationOutbox } from "../../../../server/notifications";
import { FixedWindowRateLimiter } from "../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../server/session";
import {
  handleListQueuedAlerts,
  handleRunEscalationSweep,
} from "../../../../server/sweep-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1024;
// 30 timer checks per minute per agency user. The sweep is idempotent,
// this only stops a runaway script hammering the endpoint.
const sweepRateLimiter = new FixedWindowRateLimiter(30, 60_000);

function errorResponse(status: number, code: string, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** GET lists queued alerts for the session agency. Nothing is sent. */
export async function GET(request: Request): Promise<NextResponse> {
  const result = await handleListQueuedAlerts(notificationOutbox, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

/**
 * POST runs one escalation sweep for the session agency. The body
 * must be empty or an empty JSON object: the agency scope comes from
 * the verified session only, so any supplied field, including a
 * spoofed agencyId, is rejected at this boundary.
 */
export async function POST(request: Request): Promise<NextResponse> {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return errorResponse(400, "invalid_body", "Request body could not be read.");
  }
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    return errorResponse(413, "payload_too_large", "Request body is too large.");
  }
  if (text.trim().length > 0) {
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return errorResponse(400, "invalid_json", "Request body must be valid JSON.");
    }
    if (
      typeof body !== "object" ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).length > 0
    ) {
      return errorResponse(
        400,
        "invalid_payload",
        "Send no fields. The agency comes from your session.",
      );
    }
  }

  const result = await handleRunEscalationSweep(leadRepository, notificationOutbox, {
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
    rateLimiter: sweepRateLimiter,
  });

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}
