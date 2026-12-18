import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { DEFAULT_SLA_MINUTES } from "../domain/recovery";
import { clientIdForName, DEMO_AGENCY_ID } from "../domain/seed";
import type { Lead } from "../domain/types";
import type { LeadRepository } from "./lead-repository";
import type { FixedWindowRateLimiter } from "./rate-limit";

export const leadWebhookSchema = z
  .object({
    clientName: z.string().trim().min(1).max(120),
    leadName: z.string().trim().min(1).max(120),
    enquiry: z.string().trim().min(1).max(500),
    source: z.enum([
      "website_form",
      "missed_call",
      "instagram_dm",
      "google_ads",
      "crm_webhook",
      "manual_demo",
    ]),
    sourceLabel: z.string().trim().min(1).max(80).optional(),
    channelLabel: z.string().trim().min(1).max(80).optional(),
    owner: z.string().trim().min(1).max(120),
    escalationTarget: z.string().trim().min(1).max(120),
    slaMinutes: z.number().int().min(1).max(1440).default(DEFAULT_SLA_MINUTES),
    messageDraft: z.string().trim().min(1).max(1000).optional(),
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

function defaultSourceLabel(source: LeadWebhookPayload["source"]): string {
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
  }
}

export async function handleLeadWebhook(
  repository: LeadRepository,
  input: WebhookRequestInput,
): Promise<WebhookResult> {
  const configuredApiKey = input.configuredApiKey?.trim();
  if (configuredApiKey) {
    if (!input.apiKey || !keysMatch(input.apiKey, configuredApiKey)) {
      return errorResult(401, "unauthorized", "A valid x-api-key header is required.");
    }
  }

  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(input.rateLimitKey ?? "anonymous", input.now ?? Date.now());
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

  const agencyId = input.agencyId?.trim() || DEMO_AGENCY_ID;
  const existing = await repository.findByIdempotencyKey(agencyId, idempotencyKey);
  if (existing) {
    return {
      status: 200,
      body: { ok: true, duplicate: true, lead: existing },
    };
  }

  const now = input.now ?? Date.now();
  const payload = parsed.data;
  const lead: Lead = {
    id: input.createId?.() ?? crypto.randomUUID(),
    agencyId,
    clientId: clientIdForName(payload.clientName),
    clientName: payload.clientName,
    leadName: payload.leadName,
    enquiry: payload.enquiry,
    source: payload.source,
    sourceLabel: payload.sourceLabel ?? defaultSourceLabel(payload.source),
    channelLabel: payload.channelLabel ?? "Webhook",
    owner: payload.owner,
    escalationTarget: payload.escalationTarget,
    status: "awaiting_response",
    receivedAt: now,
    deadlineAt: now + payload.slaMinutes * 60_000,
    alertedAt: now,
    escalatedAt: null,
    recoverySentAt: null,
    respondedAt: null,
    bookedAt: null,
    sequenceStep: 0,
    messageDraft:
      payload.messageDraft ??
      `Hi ${payload.leadName}, thanks for contacting ${payload.clientName}. We are reviewing your enquiry and will confirm the next step shortly.`,
    demo: false,
  };

  const created = await repository.create(lead, idempotencyKey);
  return {
    status: created.id === lead.id ? 201 : 200,
    body: { ok: true, duplicate: created.id !== lead.id, lead: created },
  };
}
