/**
 * Pure parsing for the response timer check panel. The server is the
 * authority for tenant scope and for what the sweep did; this parser
 * only guarantees the browser never renders a malformed payload as if
 * alerts were queued. Any malformed entry rejects the whole payload,
 * fail closed, matching the authenticated leads view.
 */

export type QueuedAlertKind = "owner_alert" | "escalation_alert";
export type QueuedAlertStatus = "queued" | "sent" | "failed";

export interface QueuedAlert {
  readonly id: string;
  readonly leadId: string;
  readonly kind: QueuedAlertKind;
  readonly recipient: string;
  readonly subject: string;
  readonly status: QueuedAlertStatus;
  readonly createdAt: number;
}

export interface SweepRunSummary {
  readonly scanned: number;
  readonly alerted: number;
  readonly escalated: number;
  readonly queuedAlerts: readonly QueuedAlert[];
}

export const MAX_QUEUED_ALERTS = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readRequiredString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readCount(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function parseQueuedAlert(value: unknown): QueuedAlert | null {
  if (!isRecord(value)) return null;
  const id = readRequiredString(value, "id");
  const leadId = readRequiredString(value, "leadId");
  const recipient = readRequiredString(value, "recipient");
  const subject = readRequiredString(value, "subject");
  const kind =
    value.kind === "owner_alert" || value.kind === "escalation_alert" ? value.kind : null;
  const status =
    value.status === "queued" || value.status === "sent" || value.status === "failed"
      ? value.status
      : null;
  const createdAt =
    typeof value.createdAt === "number" && Number.isFinite(value.createdAt)
      ? value.createdAt
      : null;
  if (
    id === null ||
    leadId === null ||
    recipient === null ||
    subject === null ||
    kind === null ||
    status === null ||
    createdAt === null
  ) {
    return null;
  }
  return { id, leadId, kind, recipient, subject, status, createdAt };
}

function parseQueuedAlerts(value: unknown): readonly QueuedAlert[] | null {
  if (!Array.isArray(value) || value.length > MAX_QUEUED_ALERTS) return null;
  const alerts: QueuedAlert[] = [];
  for (const item of value) {
    const alert = parseQueuedAlert(item);
    if (alert === null) return null;
    alerts.push(alert);
  }
  return alerts;
}

/** Parses POST /api/jobs/escalation-sweep success body. Null for any other shape. */
export function parseSweepRun(body: unknown): SweepRunSummary | null {
  if (!isRecord(body) || body.ok !== true || !isRecord(body.sweep)) return null;
  const scanned = readCount(body.sweep, "scanned");
  const alerted = readCount(body.sweep, "alerted");
  const escalated = readCount(body.sweep, "escalated");
  const queuedAlerts = parseQueuedAlerts(body.queuedAlerts);
  if (scanned === null || alerted === null || escalated === null || queuedAlerts === null) {
    return null;
  }
  return { scanned, alerted, escalated, queuedAlerts };
}

/** Parses GET /api/jobs/escalation-sweep success body. Null for any other shape. */
export function parseQueuedAlertsBody(body: unknown): readonly QueuedAlert[] | null {
  if (!isRecord(body) || body.ok !== true) return null;
  return parseQueuedAlerts(body.queuedAlerts);
}

export function queuedAlertKindLabel(kind: QueuedAlertKind): string {
  return kind === "escalation_alert" ? "Escalation alert" : "Owner alert";
}

/** Honest status copy: queued never claims delivery. */
export function queuedAlertStatusLabel(status: QueuedAlertStatus): string {
  if (status === "sent") return "Sent";
  if (status === "failed") return "Failed";
  return "Queued, not sent yet";
}

export function sweepSummaryMessage(summary: SweepRunSummary): string {
  const leadWord = summary.scanned === 1 ? "lead" : "leads";
  return (
    `Timer check done. Scanned ${summary.scanned} ${leadWord}, ` +
    `alerted ${summary.alerted}, escalated ${summary.escalated}. ` +
    "Alerts stay queued until a provider is connected."
  );
}

export function sweepErrorMessage(status: number, errorCode: string | null): string {
  if (status === 401 || errorCode === "authentication_required") {
    return "Your session has ended. Sign in again, then run the timer check.";
  }
  if (status === 403 || errorCode === "permission_denied") {
    return "Your role cannot run the timer check. Ask an agency admin for operator access.";
  }
  if (status === 429 || errorCode === "rate_limited") {
    return "Too many timer checks just now. Wait a minute, then try again.";
  }
  if (status === 503 || errorCode === "auth_not_configured") {
    return "Sign in is not configured on this deployment yet, so the timer check cannot run.";
  }
  return "The timer check could not run. Check your connection, then try again.";
}

/** Automatic timer check status for the signed in agency only. */
export interface SweepSchedule {
  readonly enabled: boolean;
  readonly intervalSeconds: number | null;
  readonly configError: string | null;
  readonly running: boolean;
  readonly startedAt: number | null;
  readonly nextRunAt: number | null;
  readonly lastAgencyRun: {
    readonly startedAt: number;
    readonly finishedAt: number;
    readonly scanned: number;
    readonly alerted: number;
    readonly escalated: number;
    readonly failed: boolean;
  } | null;
}

function readNullableTimestamp(record: Record<string, unknown>, key: string): number | null | undefined {
  const value = record[key];
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseAgencyRun(value: unknown): SweepSchedule["lastAgencyRun"] | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const startedAt = readNullableTimestamp(value, "startedAt");
  const finishedAt = readNullableTimestamp(value, "finishedAt");
  const scanned = readCount(value, "scanned");
  const alerted = readCount(value, "alerted");
  const escalated = readCount(value, "escalated");
  if (
    startedAt === null || startedAt === undefined ||
    finishedAt === null || finishedAt === undefined ||
    finishedAt < startedAt ||
    scanned === null || alerted === null || escalated === null ||
    typeof value.failed !== "boolean"
  ) {
    return undefined;
  }
  return { startedAt, finishedAt, scanned, alerted, escalated, failed: value.failed };
}

/** Parses GET /api/jobs/sweep-schedule success body. Null for any other shape. */
export function parseSweepSchedule(body: unknown): SweepSchedule | null {
  if (!isRecord(body) || body.ok !== true || !isRecord(body.schedule)) return null;
  const schedule = body.schedule;
  const intervalSeconds = schedule.intervalSeconds;
  const intervalValid =
    intervalSeconds === null ||
    (typeof intervalSeconds === "number" &&
      Number.isInteger(intervalSeconds) &&
      intervalSeconds >= 10 &&
      intervalSeconds <= 3600);
  const configError = schedule.configError;
  const startedAt = readNullableTimestamp(schedule, "startedAt");
  const nextRunAt = readNullableTimestamp(schedule, "nextRunAt");
  const lastAgencyRun = parseAgencyRun(schedule.lastAgencyRun);
  if (
    typeof schedule.enabled !== "boolean" ||
    !intervalValid ||
    (schedule.enabled && intervalSeconds === null) ||
    (!schedule.enabled && intervalSeconds !== null) ||
    !(configError === null || (typeof configError === "string" && configError.length > 0 && configError.length <= 300)) ||
    typeof schedule.running !== "boolean" ||
    startedAt === undefined ||
    nextRunAt === undefined ||
    lastAgencyRun === undefined
  ) {
    return null;
  }
  return {
    enabled: schedule.enabled,
    intervalSeconds,
    configError,
    running: schedule.running,
    startedAt,
    nextRunAt,
    lastAgencyRun,
  };
}

function formatClockTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** Honest automatic schedule copy: never claims a run that did not happen. */
export function sweepScheduleMessage(schedule: SweepSchedule): string {
  if (schedule.configError !== null) {
    return `Automatic timer check is off. ${schedule.configError}`;
  }
  if (!schedule.enabled || schedule.intervalSeconds === null) {
    return (
      "Automatic timer check is off on this deployment, so deadlines are only " +
      "checked when an operator runs the check below."
    );
  }
  const base =
    `Automatic timer check is on, every ${schedule.intervalSeconds} seconds ` +
    "while this server process runs.";
  const last = schedule.lastAgencyRun;
  if (last === null) {
    return (
      `${base} No automatic run for your agency yet. It starts checking once ` +
      "your agency has stored leads."
    );
  }
  if (last.failed) {
    return (
      `${base} The last automatic run for your agency at ${formatClockTime(last.finishedAt)} ` +
      "failed and will retry on the next interval. Run the check below if a lead is waiting."
    );
  }
  const leadWord = last.scanned === 1 ? "lead" : "leads";
  return (
    `${base} Last automatic run for your agency at ${formatClockTime(last.finishedAt)} ` +
    `scanned ${last.scanned} ${leadWord}, alerted ${last.alerted}, escalated ${last.escalated}.`
  );
}
