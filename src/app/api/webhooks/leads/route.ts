import { NextResponse } from "next/server";
import { leadRepository } from "../../../../server/lead-repository";
import { handleLeadWebhook } from "../../../../server/webhook-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 64 * 1024;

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
    body = await request.json();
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
  });

  return NextResponse.json(result.body, { status: result.status });
}
