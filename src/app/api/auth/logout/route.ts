import { NextResponse } from "next/server";
import { handleLogout } from "../../../../server/login";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const result = handleLogout(new URL(request.url).protocol === "https:");
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store", "Set-Cookie": result.setCookie },
  });
}
