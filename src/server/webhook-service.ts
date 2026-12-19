import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DEFAULT_SLA_MINUTES } from "../domain/recovery";
import { intakeRuleSnapshot } from "../domain/recovery-rules";
import { clientIdForName, DEMO_AGENCY_ID } from "../domain/seed";
import type { Lead, LeadSource } from "../domain/types";
import type { LeadRepository } from "./lead-repository";
import {
  hashLeadSourceKey,
  type LeadSourceRepository,
  type StoredLeadSource,
} from "./lead-source-repository";
import type { FixedWindowRateLimiter } from "./rate-limit";
import type { RuleRepository } from "./rule-repository";
import {
  recordAuditEvent,
  WEBHOOK_ACTOR,
  type AuditRepository,
} from "./audit-repository";

const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

function webhookText(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(NO_CONTROL_CHARACTERS, "Control characters are not allowed.");
}

/**
 * Routing fields (clientName, source, owner, escalationTarget,
 * slaMinutes) are optional in the schema because a per client lead
 * source key supplies them from the server. Without a source key they
 * are required, which handleLeadWebhook enforces after parsing. With
 * a source key, a routing field that conflicts with the source is
 * rejected so a misconfigured integration fails loudly instead of
 * silently landing leads with the wrong client or owner.
 */
export const leadWebhookSchema = z
  .object({
    clientName: webhookText(120).optional(),
    leadName: webhookText(120),
    enquiry: webhookText(500),
    source: z
      .enum([
        "website_form",
        "missed_call",
        "instagram_dm",
        "google_ads",
        "crm_webhook",
        "manual_demo",
      ])
      .optional(),
    sourceLabel: webhookText(80).optional(),
    channelLabel: webhookText(80).optional(),
    owner: webhookText(120).optional(),
    escalationTarget: webhookText(120).optional(),
    slaMinutes: z.number().int().min(1).max(1440).optional(),
    messageDraft: webhookText(1000).optional(),
  })
  .strict();

export type LeadWebhookPayload = z.infer<typeof leadWebhookSchema>;

export interface WebhookResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export interface WebhookRequestInput {
  readonly body: unknown;
  readonly apiKey: string | null;
  readonly idempotencyKey: string | null;
  readonly configuredApiKey?: string | undefined;
  readonly now?: number;
  readonly createId?: () => string;
  readonly rateLimiter?: FixedWindowRateLimiter;
  readonly rateLimitKey?: string;
  /**
   * Tenant scope resolved by the server from the API key or route
   * configuration. Never read from the request payload: the strict
   * schema rejects an agencyId field, so callers cannot spoof a tenant.
   */
  readonly agencyId?: string | undefined;
  /**
   * Per client lead sources. A presented key with the lrk_ prefix is
   * resolved by hash to its agency, client and routing defaults.
   * Unknown or revoked source keys are rejected with the same generic
   * 401 as a wrong demo key.
   */
  readonly leadSources?: LeadSourceRepository | undefined;
  /**
   * Agency recovery rules. The default rule for the resolved agency,
   * if any, is snapshotted onto the lead and wins over payload or
   * lead source response target and escalation target.
   */
  readonly rules?: RuleRepository | undefined;
  readonly audit?: AuditRepository | undefined;
}

function errorResult(status: number, code: string, message: string, details?: unknown): WebhookResult {
  return {
    status,
    body: {
      ok: false,
      error: {
        code,
        message,
        ...(details === undefined ? {} : { details }),
      },
    },
  };
}

function keysMatch(provided: string, configured: string): boolean {
  const providedBuffer = Buffer.from(provided);
  const configuredBuffer = Buffer.from(configured);
  if (providedBuffer.length !== configuredBuffer.length) {
    return false;
  }
  return timingSafeEqual(providedBuffer, configuredBuffer);
}

function defaultSourceLabel(source: LeadSource): string {
  switch (source) {
    case "website_form":
      return "Website form";
    case "missed_call":
      return "Missed call";
    case "instagram_dm":
      return "Instagram DM";
    case "google_ads":
      return "Google Ads";
    case "crm_webhook":
      return "CRM webhook";
    case "manual_demo":
      return "Manual demo";
    case "manual_entry":
      return "Manual entry";
  }
}

interface ResolvedRouting {
  readonly agencyId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly source: LeadSource;
  readonly owner: string;
  readonly escalationTarget: string;
  readonly slaMinutes: number;
}

function resolveRouting(
  payload: LeadWebhookPayload,
  source: StoredLeadSource | null,
  configuredAgencyId: string | undefined,
): { readonly ok: true; readonly routing: ResolvedRouting } | { readonly ok: false; readonly result: WebhookResult } {
  if (source) {
    const conflicts: { path: string; message: string }[] = [];
    if (
      payload.clientName !== undefined &&
      payload.clientName.trim().toLowerCase() !== source.clientName.trim().toLowerCase()
    ) {
      conflicts.push({ path: "clientName", message: "Does not match the client for this lead source key." });
    }
    if (payload.source !== undefined && payload.source !== source.kind) {
      conflicts.push({ path: "source", message: "Does not match the type for this lead source key." });
    }
    if (payload.owner !== undefined && payload.owner !== source.defaultOwner) {
      conflicts.push({ path: "owner", message: "Routing for this lead source key is fixed on the server." });
    }
    if (payload.escalationTarget !== undefined && payload.escalationTarget !== source.escalationTarget) {
      conflicts.push({
        path: "escalationTarget",
        message: "Routing for this lead source key is fixed on the server.",
      });
    }
    if (payload.slaMinutes !== undefined && payload.slaMinutes !== source.slaMinutes) {
      conflicts.push({ path: "slaMinutes", message: "Response target for this lead source key is fixed on the server." });
    }
    if (conflicts.length > 0) {
      return {
        ok: false,
        result: errorResult(
          400,
          "source_routing_mismatch",
          "Payload routing does not match this lead source key.",
          conflicts,
        ),
      };
    }
    return {
      ok: true,
      routing: {
        agencyId: source.agencyId,
        clientId: source.clientId,
        clientName: source.clientName,
        source: source.kind,
        owner: source.defaultOwner,
        escalationTarget: source.escalationTarget,
        slaMinutes: source.slaMinutes,
      },
    };
  }

  const missing: { path: string; message: string }[] = [];
  if (payload.clientName === undefined) missing.push({ path: "clientName", message: "Required without a lead source key." });
  if (payload.source === undefined) missing.push({ path: "source", message: "Required without a lead source key." });
  if (payload.owner === undefined) missing.push({ path: "owner", message: "Required without a lead source key." });
  if (payload.escalationTarget === undefined) {
    missing.push({ path: "escalationTarget", message: "Required without a lead source key." });
  }
  if (missing.length > 0 || !payload.clientName || !payload.source || !payload.owner || !payload.escalationTarget) {
    return {
      ok: false,
      result: errorResult(400, "invalid_payload", "Lead payload failed validation.", missing),
    };
  }
  return {
    ok: true,
    routing: {
      agencyId: configuredAgencyId?.trim() || DEMO_AGENCY_ID,
      clientId: clientIdForName(payload.clientName),
      clientName: payload.clientName,
      source: payload.source,
      owner: payload.owner,
      escalationTarget: payload.escalationTarget,
      slaMinutes: payload.slaMinutes ?? DEFAULT_SLA_MINUTES,
    },
  };
}

export async function handleLeadWebhook(
  repository: LeadRepository,
  input: WebhookRequestInput,
): Promise<WebhookResult> {
  const presentedKey = input.apiKey?.trim() || null;
  let source: StoredLeadSource | null = null;
  if (presentedKey?.startsWith("lrk_")) {
    const found = input.leadSources
      ? await input.leadSources.findByKeyHash(hashLeadSourceKey(presentedKey))
      : null;
    if (!found || found.revokedAt !== null) {
      return errorResult(401, "unauthorized", "A valid x-api-key header is required.");
    }
    source = found;
  } else {
    const configuredApiKey = input.configuredApiKey?.trim();
    if (configuredApiKey) {
      if (!presentedKey || !keysMatch(presentedKey, configuredApiKey)) {
        return errorResult(401, "unauthorized", "A valid x-api-key header is required.");
      }
    }
  }

  if (input.rateLimiter) {
    // Source keys get their own bucket, so one noisy client form
    // cannot exhaust the limit for every other source behind one IP.
    const rateLimitKey = source ? `lead-source:${source.id}` : (input.rateLimitKey ?? "anonymous");
    const decision = input.rateLimiter.check(rateLimitKey, input.now ?? Date.now());
    if (!decision.allowed) {
      return errorResult(429, "rate_limited", "Too many webhook requests. Retry later.", {
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    }
  }

  const parsed = leadWebhookSchema.safeParse(input.body);
  if (!parsed.success) {
    return errorResult(400, "invalid_payload", "Lead payload failed validation.", parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })));
  }

  const idempotencyKey = input.idempotencyKey?.trim() || crypto.randomUUID();
  if (idempotencyKey.length > 200) {
    return errorResult(400, "invalid_idempotency_key", "Idempotency-Key must be 200 characters or fewer.");
  }

  const resolved = resolveRouting(parsed.data, source, input.agencyId);
  if (!resolved.ok) {
    return resolved.result;
  }
  const { routing } = resolved;
  const now = input.now ?? Date.now();

  const existing = await repository.findByIdempotencyKey(routing.agencyId, idempotencyKey);
  if (existing) {
    await markSourceUsed(input.leadSources, source, now);
    return {
      status: 200,
      body: { ok: true, duplicate: true, lead: existing },
    };
  }

  const payload = parsed.data;
  let snapshot;
  try {
    const defaultRule = input.rules ? await input.rules.getDefault(routing.agencyId) : null;
    snapshot = intakeRuleSnapshot(defaultRule, {
      slaMinutes: routing.slaMinutes,
      escalationTarget: routing.escalationTarget,
    });
  } catch {
    return errorResult(
      503,
      "rule_lookup_failed",
      "The agency recovery rule could not be checked. Retry with the same Idempotency-Key.",
    );
  }
  const lead: Lead = {
    id: input.createId?.() ?? crypto.randomUUID(),
    agencyId: routing.agencyId,
    clientId: routing.clientId,
    clientName: routing.clientName,
    leadName: payload.leadName,
    enquiry: payload.enquiry,
    source: routing.source,
    sourceLabel: payload.sourceLabel ?? source?.name ?? defaultSourceLabel(routing.source),
    channelLabel: payload.channelLabel ?? "Webhook",
    owner: routing.owner,
    escalationTarget: snapshot.escalationTarget,
    status: "awaiting_response",
    receivedAt: now,
    deadlineAt: now + snapshot.slaMinutes * 60_000,
    alertedAt: null,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    recoveryRuleName: snapshot.recoveryRuleName,
    alertBeforeMinutes: snapshot.alertBeforeMinutes,
    maxRecoveryAttempts: snapshot.maxRecoveryAttempts,
    messageDraft:
      payload.messageDraft ??
      `Hi ${payload.leadName}, thanks for contacting ${routing.clientName}. We are reviewing your enquiry and will confirm the next step shortly.`,
    demo: false,
  };

  const created = await repository.create(lead, idempotencyKey);
  if (created.id === lead.id) {
    await recordAuditEvent(input.audit, {
      agencyId: routing.agencyId,
      action: "lead_created_webhook",
      ...WEBHOOK_ACTOR,
      subjectType: "lead",
      subjectId: created.id,
      subjectLabel: `${created.leadName} at ${created.clientName}`,
      detail: source
        ? `Webhook lead received through lead source ${source.name}. Owner ${created.owner}.`
        : `Webhook lead received. Owner ${created.owner}.`,
      createdAt: now,
    });
  }
  await markSourceUsed(input.leadSources, source, now);
  return {
    status: created.id === lead.id ? 201 : 200,
    body: { ok: true, duplicate: created.id !== lead.id, lead: created },
  };
}

async function markSourceUsed(
  leadSources: LeadSourceRepository | undefined,
  source: StoredLeadSource | null,
  now: number,
): Promise<void> {
  if (!leadSources || !source) return;
  try {
    await leadSources.markUsed(source.id, now);
  } catch {
    // A usage stamp must never fail lead intake. The lead is already
    // stored, and lastUsedAt is operational metadata, not the record.
  }
}
