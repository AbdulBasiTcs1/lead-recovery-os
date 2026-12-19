import { NextResponse } from "next/server";
import { leadRepository } from "../../../../server/lead-repository";
import { leadSourceRepository } from "../../../../server/lead-source-repository";
import { ruleRepository } from "../../../../server/rule-repository";
import { handleLeadWebhook } from "../../../../server/webhook-service";
import { FixedWindowRateLimiter } from "../../../../server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 64 * 1024;
const webhookRateLimiter = new FixedWindowRateLimiter(60, 60_000);

export async function POST(request: Request): Promise<NextResponse> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { ok: false, error: { code: "payload_too_large", message: "Request body is too large." } },
      { status: 413 },
    );
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
      return NextResponse.json(
        { ok: false, error: { code: "payload_too_large", message: "Request body is too large." } },
        { status: 413 },
      );
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json(
      { ok: false, error: { code: "invalid_json", message: "Request body must be valid JSON." } },
      { status: 400 },
    );
  }

  const result = await handleLeadWebhook(leadRepository, {
    body,
    apiKey: request.headers.get("x-api-key"),
    idempotencyKey: request.headers.get("idempotency-key"),
    configuredApiKey: process.env.DEMO_WEBHOOK_API_KEY,
    agencyId: process.env.LEAD_RECOVERY_AGENCY_ID,
    leadSources: leadSourceRepository,
    rules: ruleRepository,
    rateLimiter: webhookRateLimiter,
    rateLimitKey:
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      "anonymous",
  });

  return NextResponse.json(result.body, { status: result.status });
}
