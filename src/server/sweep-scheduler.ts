import { runEscalationSweep } from "./escalation-job";
import { leadRepository, type LeadRepository } from "./lead-repository";
import { notificationOutbox, type NotificationOutbox } from "./notifications";

/**
 * Interval runner for the escalation sweep.
 *
 * The sweep itself (escalation-job.ts) is idempotent and tenant scoped
 * per agency. This runner calls it on a timer for every agency that
 * has stored leads, so owners are alerted and breached leads escalate
 * without an operator pressing a button. It runs inside the web server
 * process, started from src/instrumentation.ts. That is honest for the
 * current single process demo store: if the server stops, the timer
 * stops, and a multi instance deployment should move this to a real
 * queue or cron worker before relying on it. The sweep being
 * idempotent means overlapping runners still cannot double alert or
 * double escalate.
 *
 * Configuration: LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS. Unset means
 * every 60 seconds. "off" or "0" disables the automatic check. Any
 * other value must be a whole number from 10 to 3600; an invalid value
 * disables the runner and is reported in the status instead of
 * crashing the server or silently guessing.
 */

export const SWEEP_INTERVAL_ENV = "LEAD_RECOVERY_SWEEP_INTERVAL_SECONDS";
export const DEFAULT_SWEEP_INTERVAL_SECONDS = 60;
export const MIN_SWEEP_INTERVAL_SECONDS = 10;
export const MAX_SWEEP_INTERVAL_SECONDS = 3600;

export interface SweepScheduleConfig {
  readonly enabled: boolean;
  readonly intervalSeconds: number | null;
  readonly configError: string | null;
}

export function parseSweepScheduleConfig(raw: string | undefined): SweepScheduleConfig {
  const value = raw?.trim() ?? "";
  if (value.length === 0) {
    return { enabled: true, intervalSeconds: DEFAULT_SWEEP_INTERVAL_SECONDS, configError: null };
  }
  const lowered = value.toLowerCase();
  if (lowered === "off" || lowered === "0") {
    return { enabled: false, intervalSeconds: null, configError: null };
  }
  if (!/^\d+$/.test(value)) {
    return invalidConfig();
  }
  const seconds = Number(value);
  if (
    !Number.isInteger(seconds) ||
    seconds < MIN_SWEEP_INTERVAL_SECONDS ||
    seconds > MAX_SWEEP_INTERVAL_SECONDS
  ) {
    return invalidConfig();
  }
  return { enabled: true, intervalSeconds: seconds, configError: null };
}

function invalidConfig(): SweepScheduleConfig {
  return {
    enabled: false,
    intervalSeconds: null,
    configError:
      `${SWEEP_INTERVAL_ENV} must be "off" or a whole number of seconds ` +
      `from ${MIN_SWEEP_INTERVAL_SECONDS} to ${MAX_SWEEP_INTERVAL_SECONDS}. ` +
      "The automatic timer check is disabled until it is fixed.",
  };
}

/** Last automatic run outcome for one agency. Counts are that agency only. */
export interface AgencySweepRun {
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly scanned: number;
  readonly alerted: number;
  readonly escalated: number;
  readonly failed: boolean;
}

/**
 * Status safe to show one signed in agency: schedule facts plus that
 * agency's own last run. Other agencies and their counts never appear.
 */
export interface SweepScheduleStatus {
  readonly enabled: boolean;
  readonly intervalSeconds: number | null;
  readonly configError: string | null;
  readonly running: boolean;
  readonly startedAt: number | null;
  readonly nextRunAt: number | null;
  readonly lastAgencyRun: AgencySweepRun | null;
}

export interface SweepRunOnceResult {
  readonly skipped: boolean;
  readonly agencies: number;
  readonly scanned: number;
  readonly alerted: number;
  readonly escalated: number;
  readonly failedAgencies: number;
}

interface SweepSchedulerOptions {
  readonly now?: () => number;
  readonly setIntervalFn?: (callback: () => void, ms: number) => unknown;
  readonly clearIntervalFn?: (handle: unknown) => void;
  readonly onError?: (agencyId: string, error: unknown) => void;
}

export class SweepScheduler {
  private timer: unknown = null;
  private running = false;
  private startedAt: number | null = null;
  private nextRunAt: number | null = null;
  private readonly lastRunByAgency = new Map<string, AgencySweepRun>();
  private readonly now: () => number;
  private readonly setIntervalFn: (callback: () => void, ms: number) => unknown;
  private readonly clearIntervalFn: (handle: unknown) => void;
  private readonly onError: (agencyId: string, error: unknown) => void;

  constructor(
    private readonly repository: LeadRepository,
    private readonly outbox: NotificationOutbox,
    private readonly config: SweepScheduleConfig,
    options: SweepSchedulerOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.setIntervalFn =
      options.setIntervalFn ??
      ((callback, ms) => {
        const handle = setInterval(callback, ms);
        // The timer must never keep a shutting down server alive.
        if (typeof handle === "object" && handle !== null && "unref" in handle) {
          (handle as { unref: () => void }).unref();
        }
        return handle;
      });
    this.clearIntervalFn =
      options.clearIntervalFn ??
      ((handle) => {
        clearInterval(handle as ReturnType<typeof setInterval>);
      });
    this.onError =
      options.onError ??
      ((agencyId, error) => {
        console.error(`Automatic escalation sweep failed for agency ${agencyId}.`, error);
      });
  }

  /** Starts the timer once. Returns false when disabled or already started. */
  start(): boolean {
    if (!this.config.enabled || this.config.intervalSeconds === null || this.timer !== null) {
      return false;
    }
    const intervalMs = this.config.intervalSeconds * 1000;
    this.startedAt = this.now();
    this.nextRunAt = this.startedAt + intervalMs;
    this.timer = this.setIntervalFn(() => {
      void this.runOnce();
    }, intervalMs);
    return true;
  }

  stop(): void {
    if (this.timer !== null) {
      this.clearIntervalFn(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
  }

  get isStarted(): boolean {
    return this.timer !== null;
  }

  /**
   * One pass over every agency with stored leads. A run that overlaps
   * a run still in progress is skipped, so a slow sweep can never pile
   * up. One agency failing never stops the others, and the failure is
   * recorded on that agency's status without internal error details.
   */
  async runOnce(): Promise<SweepRunOnceResult> {
    if (this.running) {
      return { skipped: true, agencies: 0, scanned: 0, alerted: 0, escalated: 0, failedAgencies: 0 };
    }
    this.running = true;
    const runStartedAt = this.now();
    if (this.timer !== null && this.config.intervalSeconds !== null) {
      this.nextRunAt = runStartedAt + this.config.intervalSeconds * 1000;
    }
    let agencies = 0;
    let scanned = 0;
    let alerted = 0;
    let escalated = 0;
    let failedAgencies = 0;
    try {
      const agencyIds = await this.repository.listAgencyIds();
      for (const agencyId of agencyIds) {
        agencies += 1;
        const agencyStartedAt = this.now();
        try {
          const result = await runEscalationSweep(
            this.repository,
            this.outbox,
            agencyId,
            agencyStartedAt,
          );
          scanned += result.scanned;
          alerted += result.alertedLeadIds.length;
          escalated += result.escalatedLeadIds.length;
          this.lastRunByAgency.set(agencyId, {
            startedAt: agencyStartedAt,
            finishedAt: this.now(),
            scanned: result.scanned,
            alerted: result.alertedLeadIds.length,
            escalated: result.escalatedLeadIds.length,
            failed: false,
          });
        } catch (error) {
          failedAgencies += 1;
          this.onError(agencyId, error);
          this.lastRunByAgency.set(agencyId, {
            startedAt: agencyStartedAt,
            finishedAt: this.now(),
            scanned: 0,
            alerted: 0,
            escalated: 0,
            failed: true,
          });
        }
      }
    } catch (error) {
      // Listing agencies itself failed. Record it against no tenant and
      // keep the timer alive for the next interval.
      failedAgencies += 1;
      this.onError("(agency list)", error);
    } finally {
      this.running = false;
    }
    return { skipped: false, agencies, scanned, alerted, escalated, failedAgencies };
  }

  statusForAgency(agencyId: string): SweepScheduleStatus {
    return {
      enabled: this.config.enabled,
      intervalSeconds: this.config.intervalSeconds,
      configError: this.config.configError,
      running: this.running,
      startedAt: this.startedAt,
      nextRunAt: this.nextRunAt,
      lastAgencyRun: this.lastRunByAgency.get(agencyId) ?? null,
    };
  }
}

const globalForScheduler = globalThis as typeof globalThis & {
  leadRecoverySweepScheduler?: SweepScheduler;
};

/**
 * The one scheduler for this server process, created from the
 * environment on first use and started if enabled. Called from
 * instrumentation at server start, and again from the status route so
 * a deployment where instrumentation did not run still self heals
 * instead of reporting a timer that never started. Starting is
 * idempotent.
 */
export function ensureSweepSchedulerStarted(): SweepScheduler {
  const existing = globalForScheduler.leadRecoverySweepScheduler;
  if (existing) {
    existing.start();
    return existing;
  }
  const scheduler = new SweepScheduler(
    leadRepository,
    notificationOutbox,
    parseSweepScheduleConfig(process.env[SWEEP_INTERVAL_ENV]),
  );
  globalForScheduler.leadRecoverySweepScheduler = scheduler;
  scheduler.start();
  return scheduler;
}
