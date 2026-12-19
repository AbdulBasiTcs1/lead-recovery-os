import { z } from "zod";
import type { ClientLocation } from "../domain/clients";
import { clientIdForName } from "../domain/seed";
import type { ClientRepository } from "./client-repository";
import {
  auditActorFromContext,
  recordAuditEvent,
  type AuditRepository,
} from "./audit-repository";
import type { FixedWindowRateLimiter } from "./rate-limit";
import { requireSession } from "./session";

export interface ClientsApiResult {
  readonly status: number;
  readonly retryAfterSeconds?: number;
  readonly body:
    | { readonly ok: true; readonly clients: readonly ClientLocation[] }
    | { readonly ok: true; readonly client: ClientLocation }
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
): ClientsApiResult {
  return {
    status,
    body: { ok: false, error: details === undefined ? { code, message } : { code, message, details } },
  };
}

/** Client locations for the session agency only. Requires clients:read. */
export async function handleListClients(
  repository: ClientRepository,
  input: {
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
  },
): Promise<ClientsApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "clients:read", input.nowSeconds);
  if (!guard.ok) {
    return error(guard.status, guard.code, guard.message);
  }
  const clients = await repository.list(guard.context.agencyId);
  return {
    status: 200,
    body: { ok: true, clients: clients.filter((client) => client.agencyId === guard.context.agencyId) },
  };
}

const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001f\u007f]*$/;

function clientText(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(NO_CONTROL_CHARACTERS, "Control characters are not allowed.");
}

const createClientSchema = z
  .object({
    name: clientText(120),
    defaultOwner: clientText(120),
    escalationTarget: clientText(120),
    slaMinutes: z.number().int().min(1).max(1440).default(5),
  })
  .strict();

/**
 * Create a client location for the session agency. Requires
 * clients:write, so client viewers can never add clients. The strict
 * schema rejects a spoofed agencyId or id. The id is derived from the
 * name on the server, matching the clientId manual and webhook leads
 * already carry, so lead counts join to the client without a mapping
 * table. A duplicate name in the same agency returns 409.
 */
export async function handleCreateClient(
  repository: ClientRepository,
  input: {
    readonly body: unknown;
    readonly cookieHeader: string | null;
    readonly sessionSecret: string | undefined;
    readonly nowSeconds?: number;
    readonly nowMs?: number;
    readonly rateLimiter?: FixedWindowRateLimiter;
    readonly audit?: AuditRepository;
  },
): Promise<ClientsApiResult> {
  const guard = requireSession(input.cookieHeader, input.sessionSecret, "clients:write", input.nowSeconds);
  if (!guard.ok) {
    return error(guard.status, guard.code, guard.message);
  }

  const nowMs = input.nowMs ?? Date.now();
  if (input.rateLimiter) {
    const decision = input.rateLimiter.check(`${guard.context.agencyId}:${guard.context.userId}`, nowMs);
    if (!decision.allowed) {
      return {
        ...error(429, "rate_limited", "Too many client changes. Wait, then try again."),
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }

  const parsed = createClientSchema.safeParse(input.body);
  if (!parsed.success) {
    return error(
      400,
      "invalid_payload",
      "Client details failed validation.",
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }

  const client: ClientLocation = {
    id: clientIdForName(parsed.data.name),
    agencyId: guard.context.agencyId,
    name: parsed.data.name,
    defaultOwner: parsed.data.defaultOwner,
    escalationTarget: parsed.data.escalationTarget,
    slaMinutes: parsed.data.slaMinutes,
    createdAt: nowMs,
  };
  const created = await repository.create(client);
  if (created === null) {
    return error(409, "client_exists", "A client location with that name already exists for your agency.");
  }
  await recordAuditEvent(input.audit, {
    agencyId: guard.context.agencyId,
    action: "client_created",
    ...auditActorFromContext(guard.context),
    subjectType: "client",
    subjectId: created.id,
    subjectLabel: created.name,
    detail: `Client location added. Default owner ${created.defaultOwner}, response target ${created.slaMinutes} minutes.`,
    createdAt: nowMs,
  });
  return { status: 201, body: { ok: true, client: created } };
}
