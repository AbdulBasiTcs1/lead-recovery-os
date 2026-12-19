import { runEscalationSweep } from "./escalation-job";
import type { LeadRepository } from "./lead-repository";
import type { NotificationIntent, NotificationOutbox } from "./notifications";
import type { FixedWindowRateLimiter } from "./rate-limit";
import { requireSession } from "./session";
import type { SweepScheduleStatus } from "./sweep-scheduler";

/**
 * Operator triggered escalation sweep.
 *
 * The background timer job in escalation-job.ts is built to be called
 * by a scheduler. Until a scheduler and a real notification provider
 * exist, a signed in operator can run the same sweep on demand from
 * the command centre. The agency scope comes from the verified
 * session only, never from the request body, and the response reports
 * queued notification intents honestly: queued means recorded in the
 * outbox, not delivered.
 */

export const MAX_QUEUED_ALERTS_RETURNED = 100;

export interface QueuedAlertView {
  readonly id: string;
  readonly leadId: string;
  readonly kind: NotificationIntent["kind"];
  readonly recipient: string;
  readonly subject: string;
  readonly status: NotificationIntent["status"];
  readonly createdAt: number;
}

export interface SweepApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | {
        readonly ok: true;
        readonly sweep: {
          readonly scanned: number;
          readonly alerted: number;
          readonly escalated: number;
        };
        readonly queuedAlerts: readonly QueuedAlertView[];
      }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

export interface QueuedAlertsApiResult {
  readonly status: number;
  readonly body:
    | { readonly ok: true; readonly queuedAlerts: readonly QueuedAlertView[] }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

function toView(intent: NotificationIntent): QueuedAlertView {
  return {
    id: intent.id,
    leadId: intent.leadId,
    kind: intent.kind,
    recipient: intent.recipient,
    subject: intent.subject,
    status: intent.status,
    createdAt: intent.createdAt,
  };
}

/** Newest first, capped, tenant filtered by the outbox list call. */
async function queuedAlertViews(
  outbox: NotificationOutbox,
  agencyId: string,
): Promise<QueuedAlertView[]> {
  const intents = await outbox.list(agencyId);
  return [...intents]
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .slice(0, MAX_QUEUED_ALERTS_RETURNED)
    .map(toView);
}

/**
 * Runs one sweep for the session agency. Requires the jobs:run
 * permission, so client viewers can never trigger escalation. The
 * sweep itself is idempotent, so a double click or retried request
 * never double alerts or double escalates.
 */
export async function handleRunEscalationSweep(
  repository: LeadRepository,
  outbox: NotificationOutbox,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
  },
): Promise<SweepApiResult> {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "jobs:run",
    input.nowSeconds,
  );
  if (!guard.ok) {
    return {
      status: guard.status,
      body: { ok: false, error: { code: guard.code, message: guard.message } },
    };
  }

  const nowMs = input.nowMs ?? Date.now();
  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(
      `${guard.context.agencyId}:${guard.context.userId}`,
      nowMs,
    );
    if (!decision.allowed) {
      return {
        status: 429,
        retryAfterSeconds: decision.retryAfterSeconds,
        body: {
          ok: false,
          error: {
            code: "rate_limited",
            message: "Too many timer checks. Wait, then try again.",
          },
        },
      };
    }
  }

  const result = await runEscalationSweep(
    repository,
    outbox,
    guard.context.agencyId,
    nowMs,
  );
  return {
    status: 200,
    body: {
      ok: true,
      sweep: {
        scanned: result.scanned,
        alerted: result.alertedLeadIds.length,
        escalated: result.escalatedLeadIds.length,
      },
      queuedAlerts: await queuedAlertViews(outbox, guard.context.agencyId),
    },
  };
}

/**
 * Lists queued notification intents for the session agency without
 * running a sweep. Requires leads:read, matching who can see the
 * queue the alerts belong to.
 */
export async function handleListQueuedAlerts(
  outbox: NotificationOutbox,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<QueuedAlertsApiResult> {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "leads:read",
    input.nowSeconds,
  );
  if (!guard.ok) {
    return {
      status: guard.status,
      body: { ok: false, error: { code: guard.code, message: guard.message } },
    };
  }
  return {
    status: 200,
    body: { ok: true, queuedAlerts: await queuedAlertViews(outbox, guard.context.agencyId) },
  };
}

export interface SweepScheduleApiResult {
  readonly status: number;
  readonly body:
    | { readonly ok: true; readonly schedule: SweepScheduleStatus }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

/**
 * Automatic timer check status for the session agency. Requires the
 * jobs:run permission, matching who may run a sweep by hand. The
 * status provider is asked only for the session agency, so the
 * response can never carry another agency's run counts.
 */
export function handleSweepScheduleStatus(
  statusForAgency: (agencyId: string) => SweepScheduleStatus,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): SweepScheduleApiResult {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "jobs:run",
    input.nowSeconds,
  );
  if (!guard.ok) {
    return {
      status: guard.status,
      body: { ok: false, error: { code: guard.code, message: guard.message } },
    };
  }
  return {
    status: 200,
    body: { ok: true, schedule: statusForAgency(guard.context.agencyId) },
  };
}
