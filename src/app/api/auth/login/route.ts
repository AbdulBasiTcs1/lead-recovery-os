import { NextResponse } from "next/server";
import { configuredUsers, handleLogin } from "../../../../server/login";
import { FixedWindowRateLimiter } from "../../../../server/rate-limit";
import { configuredSessionSecret } from "../../../../server/session";
import { userRepository } from "../../../../server/user-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;
// 10 attempts per 15 minutes per client address and email pair.
const loginRateLimiter = new FixedWindowRateLimiter(10, 15 * 60_000);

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

  // Operator configured users plus users registered through signup.
  // Signup emails can never shadow a configured user.
  const allUsers = [...(configuredUsers() ?? []), ...(await userRepository.list())];
  const result = await handleLogin({
    body,
    users: allUsers.length > 0 ? allUsers : null,
    sessionSecret: configuredSessionSecret(),
    rateLimiter: loginRateLimiter,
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
