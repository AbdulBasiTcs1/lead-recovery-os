import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  recoveryRuleValuesError,
  type AgencyRecoveryRule,
} from "../domain/recovery-rules";
import type { FixedWindowRateLimiter } from "./rate-limit";
import {
  auditActorFromContext,
  recordAuditEvent,
  type AuditRepository,
} from "./audit-repository";
import type { RuleRepository } from "./rule-repository";
import { requireSession } from "./session";

export interface RulesApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | { readonly ok: true; readonly rules: readonly AgencyRecoveryRule[] }
    | { readonly ok: true; readonly rule: AgencyRecoveryRule }
    | {
        readonly ok: false;
        readonly error: {
          readonly code: string;
          readonly message: string;
          readonly details?: readonly { readonly path: string; readonly message: string }[];
        };
      };
}

function error(
  status: number,
  code: string,
  message: string,
  details?: readonly { readonly path: string; readonly message: string }[],
): RulesApiResult {
  return {
    status,
    body: { ok: false, error: details === undefined ? { code, message } : { code, message, details } },
  };
}

/** Recovery rules for the session agency only. Requires rules:read. */
export async function handleListRules(
  repository: RuleRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<RulesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "rules:read", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const rules = await repository.list(guard.context.agencyId);
  return {
    status: 200,
    body: { ok: true, rules: rules.filter((rule) => rule.agencyId === guard.context.agencyId) },
  };
}

const textField = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\u0000-\u001f\u007f]*$/, "Control characters are not allowed.");

const createRuleSchema = z
  .object({
    name: textField,
    slaMinutes: z.number().int().min(1).max(1440),
    alertBeforeMinutes: z.number().int().min(0).max(1439),
    escalationTarget: textField,
    maxRecoveryAttempts: z.number().int().min(1).max(10),
    quietHoursStart: z.string().nullable(),
    quietHoursEnd: z.string().nullable(),
    isDefault: z.boolean().default(false),
  })
  .strict()
  .refine((values) => recoveryRuleValuesError(values) === null, {
    message:
      "Alert minutes must be less than the response target, and quiet hours need a valid start and end pair or neither.",
  });

/**
 * Create a recovery rule for the session agency. Requires rules:write,
 * which only agency admins hold, because a rule sets the response
 * standard and who gets escalated to. The strict schema rejects a
 * spoofed agencyId or id field.
 */
export async function handleCreateRule(
  repository: RuleRepository,
  input: {
    readonly body: unknown;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly createId?: () => string;
    readonly audit?: AuditRepository;
  },
): Promise<RulesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "rules:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);

  const nowMs = input.nowMs ?? Date.now();
  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(`${guard.context.agencyId}:${guard.context.userId}`, nowMs);
    if (!decision.allowed) {
      return {
        ...error(429, "rate_limited", "Too many rule changes. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  const parsed = createRuleSchema.safeParse(input.body);
  if (!parsed.success) {
    return error(
      400,
      "invalid_payload",
      "Recovery rule failed validation.",
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }

  const rule: AgencyRecoveryRule = {
    id: input.createId?.() ?? randomUUID(),
    agencyId: guard.context.agencyId,
    name: parsed.data.name,
    slaMinutes: parsed.data.slaMinutes,
    alertBeforeMinutes: parsed.data.alertBeforeMinutes,
    escalationTarget: parsed.data.escalationTarget,
    maxRecoveryAttempts: parsed.data.maxRecoveryAttempts,
    quietHoursStart: parsed.data.quietHoursStart,
    quietHoursEnd: parsed.data.quietHoursEnd,
    isDefault: parsed.data.isDefault,
    createdAt: nowMs,
  };
  const created = await repository.create(rule);
  if (created === null) {
    return error(409, "rule_exists", "A recovery rule with that name already exists for your agency.");
  }
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "recovery_rule_created",
    ...auditActorFromContext(guard.context),
    subjectType: "recovery_rule",
    subjectId: created.id,
    subjectLabel: created.name,
    detail: created.isDefault
      ? `Recovery rule added as the default for new leads. Response target ${created.slaMinutes} minutes, escalates to ${created.escalationTarget}.`
      : `Recovery rule added. Response target ${created.slaMinutes} minutes, escalates to ${created.escalationTarget}.`,
    createdAt: nowMs,
  });
  return { status: 201, body: { ok: true, rule: created } };
}

/**
 * Delete a recovery rule in the session agency. Requires rules:write.
 * Another agency rule returns the same generic 404 as a missing one.
 */
export async function handleDeleteRule(
  repository: RuleRepository,
  input: {
    readonly id: string;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly audit?: AuditRepository;
  },
): Promise<RulesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "rules:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);

  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(
      `${guard.context.agencyId}:${guard.context.userId}`,
      input.nowMs ?? Date.now(),
    );
    if (!decision.allowed) {
      return {
        ...error(429, "rate_limited", "Too many rule changes. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  const deleted = await repository.delete(guard.context.agencyId, input.id);
  if (deleted === null) return error(404, "rule_not_found", "Recovery rule not found.");
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "recovery_rule_deleted",
    ...auditActorFromContext(guard.context),
    subjectType: "recovery_rule",
    subjectId: deleted.id,
    subjectLabel: deleted.name,
    detail: "Recovery rule deleted.",
    createdAt: input.nowMs ?? Date.now(),
  });
  return { status: 200, body: { ok: true, rule: deleted } };
}
