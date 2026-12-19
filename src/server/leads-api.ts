import { z } from "zod";
import { canTransitionLead, transitionLead } from "../domain/recovery";
import { intakeRuleSnapshot } from "../domain/recovery-rules";
import { clientIdForName } from "../domain/seed";
import { canAccessLead, scopeLeadsToTenant } from "../domain/tenancy";
import type { Lead, LeadStatus } from "../domain/types";
import type { LeadRepository } from "./lead-repository";
import {
  auditActorFromContext,
  recordAuditEvent,
  type AuditRepository,
} from "./audit-repository";
import type { RuleRepository } from "./rule-repository";
import type { FixedWindowRateLimiter } from "./rate-limit";
import { requireSession } from "./session";

export interface LeadsApiResult {
  readonly status: number;
  readonly body:
    | { readonly ok: true; readonly leads: readonly Lead[] }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

export interface LeadUpdateApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | { readonly ok: true; readonly lead: Lead }
    | {
        readonly ok: false;
        readonly error: {
          readonly code: string;
          readonly message: string;
          readonly currentStatus?: LeadStatus;
        };
      };
}

/**
 * Authenticated lead list. The agency scope comes from the verified
 * session, never from a query parameter, and results are filtered to
 * the tenant again before returning as defence in depth.
 */
export async function handleListLeads(
  repository: LeadRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<LeadsApiResult> {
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
  const leads = await repository.list(guard.context.agencyId);
  return { status: 200, body: { ok: true, leads: scopeLeadsToTenant(guard.context, leads) } };
}

const updateLeadStatusSchema = z
  .object({
    status: z.enum(["replied", "booked", "lost", "opted_out"]),
  })
  .strict();

const LEAD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function updateError(
  status: number,
  code: string,
  message: string,
  currentStatus?: LeadStatus,
): LeadUpdateApiResult {
  return {
    status,
    body: {
      ok: false,
      error: currentStatus === undefined ? { code, message } : { code, message, currentStatus },
    },
  };
}

/**
 * Authenticated lead status action (mark replied, booked, lost or
 * opted out). Requires the leads:write permission, so client viewers
 * can never mutate leads. The agency scope comes from the verified
 * session only: a lead from another agency returns the same generic
 * 404 as a lead that does not exist, so ids cannot be probed across
 * tenants. Repeating the current status is an idempotent no-op so a
 * retried request is safe. Any other move the domain transition
 * guard rejects (for example booked to lost) returns 409 with the
 * current status so the caller can refresh instead of guessing.
 */
export async function handleUpdateLeadStatus(
  repository: LeadRepository,
  input: {
    readonly leadId: string;
    readonly body: unknown;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly audit?: AuditRepository;
  },
): Promise<LeadUpdateApiResult> {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "leads:write",
    input.nowSeconds,
  );
  if (!guard.ok) {
    return updateError(guard.status, guard.code, guard.message);
  }

  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(
      `${guard.context.agencyId}:${guard.context.userId}`,
      input.nowMs,
    );
    if (!decision.allowed) {
      return {
        ...updateError(429, "rate_limited", "Too many lead updates. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  if (!LEAD_ID_PATTERN.test(input.leadId)) {
    return updateError(404, "lead_not_found", "Lead not found.");
  }

  const parsed = updateLeadStatusSchema.safeParse(input.body);
  if (!parsed.success) {
    return updateError(
      400,
      "invalid_status",
      "Status must be one of replied, booked, lost or opted_out.",
    );
  }

  const existing = await repository.getById(guard.context.agencyId, input.leadId);
  if (existing === null || !canAccessLead(guard.context, existing)) {
    return updateError(404, "lead_not_found", "Lead not found.");
  }

  const nextStatus = parsed.data.status;
  if (existing.status === nextStatus) {
    return { status: 200, body: { ok: true, lead: existing } };
  }
  if (!canTransitionLead(existing.status, nextStatus)) {
    return updateError(
      409,
      "invalid_transition",
      `A ${existing.status.replaceAll("_", " ")} lead cannot move to ${nextStatus.replaceAll("_", " ")}. Refresh the queue.`,
      existing.status,
    );
  }

  const nowMs = input.nowMs ?? Date.now();
  const updated = transitionLead(existing, nextStatus, nowMs);
  const saved = await repository.update(guard.context.agencyId, updated);
  if (saved === null) {
    return updateError(404, "lead_not_found", "Lead not found.");
  }
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "lead_status_changed",
    ...auditActorFromContext(guard.context),
    subjectType: "lead",
    subjectId: saved.id,
    subjectLabel: `${saved.leadName} at ${saved.clientName}`,
    detail: `Status changed from ${existing.status.replaceAll("_", " ")} to ${nextStatus.replaceAll("_", " ")}.`,
    createdAt: nowMs,
  });
  return { status: 200, body: { ok: true, lead: saved } };
}

const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

function manualText(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(NO_CONTROL_CHARACTERS, "Control characters are not allowed.");
}

const createLeadSchema = z
  .object({
    clientName: manualText(120),
    leadName: manualText(120),
    enquiry: manualText(500),
    owner: manualText(120),
    escalationTarget: manualText(120),
    slaMinutes: z.number().int().min(1).max(1440).default(5),
  })
  .strict();

export interface LeadCreateApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | { readonly ok: true; readonly duplicate: boolean; readonly lead: Lead }
    | {
        readonly ok: false;
        readonly error: {
          readonly code: string;
          readonly message: string;
          readonly details?: readonly { readonly path: string; readonly message: string }[];
        };
      };
}

function createError(
  status: number,
  code: string,
  message: string,
  details?: readonly { readonly path: string; readonly message: string }[],
): LeadCreateApiResult {
  return {
    status,
    body: { ok: false, error: details === undefined ? { code, message } : { code, message, details } },
  };
}

/**
 * Manual lead creation by a signed in operator. Requires leads:write,
 * so client viewers can never create leads. Agency and client scope
 * come from the verified session and the client name only: the strict
 * schema rejects a spoofed agencyId, clientId, status or demo flag.
 * The source is fixed to manual_entry on the server. An optional
 * idempotency key makes a retried submit return the same lead
 * instead of creating a duplicate.
 */
export async function handleCreateLead(
  repository: LeadRepository,
  input: {
    readonly body: unknown;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly idempotencyKey?: string | null;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly createId?: () => string;
    readonly rateLimiter?: FixedWindowRateLimiter;
    /** Agency recovery rules. The default rule, if any, is snapshotted onto the lead. */
    readonly rules?: RuleRepository;
    readonly audit?: AuditRepository;
  },
): Promise<LeadCreateApiResult> {
  const guard = requireSession(
    input.cookieHeader,
    input.sessionSecret,
    "leads:write",
    input.nowSeconds,
  );
  if (!guard.ok) {
    return createError(guard.status, guard.code, guard.message);
  }

  const nowMs = input.nowMs ?? Date.now();
  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(
      `${guard.context.agencyId}:${guard.context.userId}`,
      nowMs,
    );
    if (!decision.allowed) {
      return {
        ...createError(429, "rate_limited", "Too many leads added. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  const parsed = createLeadSchema.safeParse(input.body);
  if (!parsed.success) {
    return createError(
      400,
      "invalid_payload",
      "Lead details failed validation.",
      parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }

  const idempotencyKey = input.idempotencyKey?.trim() || crypto.randomUUID();
  if (idempotencyKey.length > 200) {
    return createError(400, "invalid_idempotency_key", "Idempotency-Key must be 200 characters or fewer.");
  }

  const agencyId = guard.context.agencyId;
  const existing = await repository.findByIdempotencyKey(agencyId, idempotencyKey);
  if (existing) {
    return { status: 200, body: { ok: true, duplicate: true, lead: existing } };
  }

  const payload = parsed.data;
  let snapshot;
  try {
    const defaultRule = input.rules ? await input.rules.getDefault(agencyId) : null;
    snapshot = intakeRuleSnapshot(defaultRule, {
      slaMinutes: payload.slaMinutes,
      escalationTarget: payload.escalationTarget,
    });
  } catch {
    // Fail closed rather than silently creating a lead under the
    // wrong standard. The idempotency key makes a retry safe.
    return createError(
      503,
      "rule_lookup_failed",
      "The agency recovery rule could not be checked. Retry in a moment.",
    );
  }
  const lead: Lead = {
    id: input.createId?.() ?? crypto.randomUUID(),
    agencyId,
    clientId: clientIdForName(payload.clientName),
    clientName: payload.clientName,
    leadName: payload.leadName,
    enquiry: payload.enquiry,
    source: "manual_entry",
    sourceLabel: "Manual entry",
    channelLabel: "Manual",
    owner: payload.owner,
    escalationTarget: snapshot.escalationTarget,
    status: "awaiting_response",
    receivedAt: nowMs,
    deadlineAt: nowMs + snapshot.slaMinutes * 60_000,
    alertedAt: null,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    recoveryRuleName: snapshot.recoveryRuleName,
    alertBeforeMinutes: snapshot.alertBeforeMinutes,
    maxRecoveryAttempts: snapshot.maxRecoveryAttempts,
    messageDraft: `Hi ${payload.leadName}, thanks for contacting ${payload.clientName}. We are reviewing your enquiry and will confirm the next step shortly.`,
    demo: false,
  };

  const created = await repository.create(lead, idempotencyKey);
  if (created.id === lead.id) {
    await recordAuditEvent(input.audit, {
      agencyId,
      action: "lead_created_manual",
      ...auditActorFromContext(guard.context),
      subjectType: "lead",
      subjectId: created.id,
      subjectLabel: `${created.leadName} at ${created.clientName}`,
      detail: `Manual lead added. Owner ${created.owner}, response target ${snapshot.slaMinutes} minutes.`,
      createdAt: nowMs,
    });
  }
  return {
    status: created.id === lead.id ? 201 : 200,
    body: { ok: true, duplicate: created.id !== lead.id, lead: created },
  };
}
