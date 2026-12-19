import { z } from "zod";
import { canTransitionLead, transitionLead } from "../domain/recovery";
import { canAccessLead, scopeLeadsToTenant } from "../domain/tenancy";
import type { Lead, LeadStatus } from "../domain/types";
import type { LeadRepository } from "./lead-repository";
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

  const updated = transitionLead(existing, nextStatus, input.nowMs ?? Date.now());
  const saved = await repository.update(guard.context.agencyId, updated);
  if (saved === null) {
    return updateError(404, "lead_not_found", "Lead not found.");
  }
  return { status: 200, body: { ok: true, lead: saved } };
}
