import { NextResponse } from "next/server";
import { configuredSessionSecret } from "../../../../server/session";
import { handleSweepScheduleStatus } from "../../../../server/sweep-api";
import { ensureSweepSchedulerStarted } from "../../../../server/sweep-scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET reports the automatic timer check schedule and the session
 * agency's last automatic run. Requires jobs:run. Reading the status
 * also makes sure the interval runner is started in this process, so
 * the status never describes a timer that is not actually running.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const scheduler = ensureSweepSchedulerStarted();
  const result = handleSweepScheduleStatus(
    (agencyId) => scheduler.statusForAgency(agencyId),
    {
      cookieHeader: request.headers.get("cookie"),
      sessionSecret: configuredSessionSecret(),
    },
  );
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
