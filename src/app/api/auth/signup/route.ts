import { NextResponse } from "next/server";
import { configuredUsers } from "../../../../server/login";
import { FixedWindowRateLimiter } from "../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../server/session";
import { handleSignup } from "../../../../server/signup";
import { userRepository } from "../../../../server/user-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;
// 5 workspace creations per hour per client address and email pair.
const signupRateLimiter = new FixedWindowRateLimiter(5, 60 * 60_000);

export async function POST(request: Request): Promise<NextResponse> {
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

  const reservedEmails = new Set((configuredUsers() ?? []).map((user) => user.email));
  const result = await handleSignup({
    body,
    users: userRepository,
    reservedEmails,
    sessionSecret: configuredSessionSecret(),
    rateLimiter: signupRateLimiter,
    clientAddress:
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      request.headers.get("x-real-ip") ||
      "anonymous",
    secureCookie: new URL(request.url).protocol === "https:",
  });

  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (result.setCookie) {
    headers["Set-Cookie"] = result.setCookie;
  }
  if (result.retryAfterSeconds) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return NextResponse.json(result.body, { status: result.status, headers });
}
