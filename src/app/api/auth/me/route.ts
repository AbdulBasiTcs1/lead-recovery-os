import { NextResponse } from "next/server";
import { handleMe } from "../../../../server/login";
import { configuredSessionSecret } from "../../../../server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const result = handleMe({
    cookieHeader: request.headers.get("cookie"),
    sessionSecret: configuredSessionSecret(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
