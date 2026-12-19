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
