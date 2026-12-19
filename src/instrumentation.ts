/**
 * Server start hook. Starts the automatic escalation sweep timer in
 * the Node.js server process so response deadlines are checked on an
 * interval without an operator pressing a button. The interval is
 * configured with LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS (default 60
 * seconds, "off" disables it). See src/server/sweep-scheduler.ts.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return;
  }
  const { ensureSweepSchedulerStarted } = await import("./server/sweep-scheduler");
  ensureSweepSchedulerStarted();
}
