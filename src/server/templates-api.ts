import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  templateBodyError,
  TEMPLATE_CHANNELS,
  type AgencyTemplate,
} from "../domain/templates";
import type { FixedWindowRateLimiter } from "./rate-limit";
import {
  auditActorFromContext,
  recordAuditEvent,
  type AuditRepository,
} from "./audit-repository";
import { requireSession } from "./session";
import type { TemplateRepository } from "./template-repository";

export interface TemplatesApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | { readonly ok: true; readonly templates: readonly AgencyTemplate[] }
    | { readonly ok: true; readonly template: AgencyTemplate }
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
): TemplatesApiResult {
  return {
    status,
    body: { ok: false, error: details === undefined ? { code, message } : { code, message, details } },
  };
}

/** Templates for the session agency only. Requires templates:read. */
export async function handleListTemplates(
  repository: TemplateRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<TemplatesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "templates:read", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);
  const templates = await repository.list(guard.context.agencyId);
  return {
    status: 200,
    body: { ok: true, templates: templates.filter((t) => t.agencyId === guard.context.agencyId) },
  };
}

const createTemplateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^\u0000-\u001f\u007f]*$/, "Control characters are not allowed."),
    channel: z.enum(TEMPLATE_CHANNELS),
    body: z
      .string()
      .trim()
      .min(10)
      .max(1000)
      .refine((body) => templateBodyError(body) === null, {
        message:
          "Use only approved facts {{lead_name}}, {{client_name}}, {{option_one}}, {{option_two}} and {{callback_window}}, and include {{lead_name}} and {{client_name}}.",
      }),
  })
  .strict();

/**
 * Create a template for the session agency. Requires templates:write,
 * which only agency admins hold, because template wording is what
 * customers receive. The strict schema rejects a spoofed agencyId, id
 * or requiresApproval field; approval is always required.
 */
export async function handleCreateTemplate(
  repository: TemplateRepository,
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
): Promise<TemplatesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "templates:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);

  const nowMs = input.nowMs ?? Date.now();
  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(`${guard.context.agencyId}:${guard.context.userId}`, nowMs);
    if (!decision.allowed) {
      return {
        ...error(429, "rate_limited", "Too many template changes. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  const parsed = createTemplateSchema.safeParse(input.body);
  if (!parsed.success) {
    return error(
      400,
      "invalid_payload",
      "Template failed validation.",
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }

  const template: AgencyTemplate = {
    id: input.createId?.() ?? randomUUID(),
    agencyId: guard.context.agencyId,
    name: parsed.data.name,
    channel: parsed.data.channel,
    body: parsed.data.body,
    requiresApproval: true,
    createdAt: nowMs,
  };
  const created = await repository.create(template);
  if (created === null) {
    return error(409, "template_exists", "A template with that name already exists for your agency.");
  }
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "template_created",
    ...auditActorFromContext(guard.context),
    subjectType: "template",
    subjectId: created.id,
    subjectLabel: created.name,
    detail: `Message template added for channel ${created.channel}. Human approval of the exact text is required.`,
    createdAt: nowMs,
  });
  return { status: 201, body: { ok: true, template: created } };
}

/**
 * Delete a template in the session agency. Requires templates:write.
 * Another agency template returns the same generic 404 as a missing one.
 */
export async function handleDeleteTemplate(
  repository: TemplateRepository,
  input: {
    readonly id: string;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly audit?: AuditRepository;
  },
): Promise<TemplatesApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "templates:write", input.nowSeconds);
  if (!guard.ok) return error(guard.status, guard.code, guard.message);

  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(
      `${guard.context.agencyId}:${guard.context.userId}`,
      input.nowMs ?? Date.now(),
    );
    if (!decision.allowed) {
      return {
        ...error(429, "rate_limited", "Too many template changes. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  const deleted = await repository.delete(guard.context.agencyId, input.id);
  if (deleted === null) return error(404, "template_not_found", "Template not found.");
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "template_deleted",
    ...auditActorFromContext(guard.context),
    subjectType: "template",
    subjectId: deleted.id,
    subjectLabel: deleted.name,
    detail: "Message template deleted.",
    createdAt: input.nowMs ?? Date.now(),
  });
  return { status: 200, body: { ok: true, template: deleted } };
}
