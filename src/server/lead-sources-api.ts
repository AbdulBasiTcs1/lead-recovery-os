import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { LEAD_SOURCE_KINDS, type LeadSource } from "../domain/lead-sources";
import type { ClientRepository } from "./client-repository";
import {
  hashLeadSourceKey,
  type LeadSourceRepository,
  type StoredLeadSource,
} from "./lead-source-repository";
import type { FixedWindowRateLimiter } from "./rate-limit";
import {
  auditActorFromContext,
  recordAuditEvent,
  type AuditRepository,
} from "./audit-repository";
import { requireSession } from "./session";

export interface LeadSourcesApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | { readonly ok: true; readonly sources: readonly LeadSource[] }
    | { readonly ok: true; readonly source: LeadSource }
    | { readonly ok: true; readonly source: LeadSource; readonly apiKey: string }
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
): LeadSourcesApiResult {
  return {
    status,
    body: { ok: false, error: details === undefined ? { code, message } : { code, message, details } },
  };
}

function rateLimited(
  limiter: FixedWindowRateLimiter | undefined,
  agencyId: string,
  userId: string,
  nowMs: number,
): LeadSourcesApiResult | null {
  if (!limiter) return null;
  const decision = limiter.check(`${agencyId}:${userId}`, nowMs);
  if (decision.allowed) return null;
  return {
    ...error(429, "rate_limited", "Too many lead source changes. Wait, then try again."),
    retryAfterSeconds: decision.retryAfterSeconds,
  };
}

/** Lead sources for the session agency only. Requires integrations:read. */
export async function handleListLeadSources(
  repository: LeadSourceRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<LeadSourcesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "integrations:read", input.nowSeconds);
  if (!guard.ok) {
    return error(guard.status, guard.code, guard.message);
  }
  const sources = await repository.list(guard.context.agencyId);
  return {
    status: 200,
    body: { ok: true, sources: sources.filter((source) => source.agencyId === guard.context.agencyId) },
  };
}

const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

function sourceText(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(NO_CONTROL_CHARACTERS, "Control characters are not allowed.");
}

const createLeadSourceSchema = z
  .object({
    clientName: sourceText(120),
    name: sourceText(80),
    kind: z.enum(LEAD_SOURCE_KINDS),
  })
  .strict();

/** 256 bits of entropy behind a recognisable prefix. Shown once only. */
export function generateLeadSourceKey(): string {
  return `lrk_${randomBytes(32).toString("base64url")}`;
}

/**
 * Create a lead source for a saved client location in the session
 * agency. Requires integrations:write, which only agency admins hold,
 * because the response contains a live webhook credential. The strict
 * schema rejects spoofed agency, client id and key fields. Routing
 * defaults are snapshotted from the client location. The full API key
 * is returned in this response only; storage keeps its SHA-256 hash.
 */
export async function handleCreateLeadSource(
  repository: LeadSourceRepository,
  clients: ClientRepository,
  input: {
    readonly body: unknown;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly createId?: () => string;
    readonly generateKey?: () => string;
    readonly audit?: AuditRepository;
  },
): Promise<LeadSourcesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "integrations:write", input.nowSeconds);
  if (!guard.ok) {
    return error(guard.status, guard.code, guard.message);
  }

  const nowMs = input.nowMs ?? Date.now();
  const limited = rateLimited(input.rateLimiter, guard.context.agencyId, guard.context.userId, nowMs);
  if (limited) return limited;

  const parsed = createLeadSourceSchema.safeParse(input.body);
  if (!parsed.success) {
    return error(
      400,
      "invalid_payload",
      "Lead source details failed validation.",
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }

  const agencyClients = await clients.list(guard.context.agencyId);
  const client = agencyClients.find(
    (entry) =>
      entry.agencyId === guard.context.agencyId &&
      entry.name.trim().toLowerCase() === parsed.data.clientName.trim().toLowerCase(),
  );
  if (!client) {
    return error(
      404,
      "client_not_found",
      "Save that client location first, then add a lead source for it.",
    );
  }

  const apiKey = input.generateKey?.() ?? generateLeadSourceKey();
  const stored: StoredLeadSource = {
    id: input.createId?.() ?? randomUUID(),
    agencyId: guard.context.agencyId,
    clientId: client.id,
    clientName: client.name,
    name: parsed.data.name,
    kind: parsed.data.kind,
    keyPrefix: apiKey.slice(0, 12),
    keyHash: hashLeadSourceKey(apiKey),
    defaultOwner: client.defaultOwner,
    escalationTarget: client.escalationTarget,
    slaMinutes: client.slaMinutes,
    createdAt: nowMs,
    lastUsedAt: null,
    revokedAt: null,
  };
  const created = await repository.create(stored);
  if (created === null) {
    return error(
      409,
      "lead_source_exists",
      "An active lead source with that name already exists for this client.",
    );
  }
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "lead_source_created",
    ...auditActorFromContext(guard.context),
    subjectType: "lead_source",
    subjectId: created.id,
    subjectLabel: `${created.name} for ${created.clientName}`,
    // Only the short key prefix is recorded, never the key itself.
    detail: `Lead source created with key prefix ${created.keyPrefix}. The full key was shown once.`,
    createdAt: nowMs,
  });
  return { status: 201, body: { ok: true, source: created, apiKey } };
}

/**
 * Revoke a lead source key. Requires integrations:write. A source from
 * another agency returns the same generic 404 as a missing source, and
 * revoking an already revoked source is a safe no-op, so a retried
 * request cannot fail spuriously. Webhook intake rejects revoked keys.
 */
export async function handleRevokeLeadSource(
  repository: LeadSourceRepository,
  input: {
    readonly id: string;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly audit?: AuditRepository;
  },
): Promise<LeadSourcesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "integrations:write", input.nowSeconds);
  if (!guard.ok) {
    return error(guard.status, guard.code, guard.message);
  }
  if (input.id.trim().length === 0 || input.id.length > 200 || !NO_CONTROL_CHARACTERS.test(input.id)) {
    return error(404, "lead_source_not_found", "That lead source no longer exists for your agency.");
  }

  const nowMs = input.nowMs ?? Date.now();
  const limited = rateLimited(input.rateLimiter, guard.context.agencyId, guard.context.userId, nowMs);
  if (limited) return limited;

  const revoked = await repository.revoke(guard.context.agencyId, input.id, nowMs);
  if (revoked === null) {
    return error(404, "lead_source_not_found", "That lead source no longer exists for your agency.");
  }
  // Revoking an already revoked source is a no-op and records nothing.
  if (revoked.revokedAt === nowMs) {
    await recordAuditEvent(input.audit, {
      agencyId: guard.context.agencyId,
      action: "lead_source_revoked",
      ...auditActorFromContext(guard.context),
      subjectType: "lead_source",
      subjectId: revoked.id,
      subjectLabel: `${revoked.name} for ${revoked.clientName}`,
      detail: `Lead source key revoked. Key prefix ${revoked.keyPrefix}.`,
      createdAt: nowMs,
    });
  }
  return { status: 200, body: { ok: true, source: revoked } };
}
