import { randomUUID } from "node:crypto";
import type {
  AgencyAuditEvent,
  AuditAction,
  AuditSubjectType,
} from "../domain/audit-log";
import type { TenantContext } from "../domain/tenancy";

/**
 * Append only audit store for one agency workspace. Events are only
 * ever appended and listed for the owning agency: there is no update
 * or delete method, so recorded history cannot be rewritten through
 * this boundary. The agency id is supplied by server code from the
 * verified session or server side routing, never from a payload.
 * The Prisma implementation must keep this contract.
 */
export interface AuditRepository {
  append(event: AgencyAuditEvent): Promise<AgencyAuditEvent>;
  /** Newest first, tenant scoped, capped at the given limit. */
  list(agencyId: string, limit: number): Promise<readonly AgencyAuditEvent[]>;
}

export class InMemoryAuditRepository implements AuditRepository {
  private readonly events: AgencyAuditEvent[] = [];

  async append(event: AgencyAuditEvent): Promise<AgencyAuditEvent> {
    this.events.push(event);
    return event;
  }

  async list(agencyId: string, limit: number): Promise<readonly AgencyAuditEvent[]> {
    const capped = Math.max(0, Math.min(Math.trunc(limit), 200));
    if (capped === 0) return [];
    return this.events
      .filter((event) => event.agencyId === agencyId)
      .slice(-capped)
      .reverse();
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryAuditRepository?: InMemoryAuditRepository;
};

export const auditRepository: AuditRepository =
  globalForRepository.leadRecoveryAuditRepository ?? new InMemoryAuditRepository();

// Always register on globalThis, production included, so every Next.js
// bundle copy (API routes, webhook intake, the sweep timer) appends to
// and reads from the one in memory store.
globalForRepository.leadRecoveryAuditRepository =
  auditRepository as InMemoryAuditRepository;

export interface AuditEventInput {
  readonly agencyId: string;
  readonly action: AuditAction;
  readonly actorUserId: string | null;
  readonly actorRole: string | null;
  readonly actorLabel: string;
  readonly subjectType: AuditSubjectType;
  readonly subjectId: string;
  readonly subjectLabel: string;
  readonly detail: string;
  readonly createdAt: number;
}

/** Actor fields for a signed in action, from the verified session. */
export function auditActorFromContext(context: TenantContext): {
  readonly actorUserId: string;
  readonly actorRole: string;
  readonly actorLabel: string;
} {
  return {
    actorUserId: context.userId,
    actorRole: context.role,
    actorLabel: `${context.userId} (${context.role.replaceAll("_", " ")})`,
  };
}

export const WEBHOOK_ACTOR = {
  actorUserId: null,
  actorRole: null,
  actorLabel: "webhook",
} as const;

export const SWEEP_ACTOR = {
  actorUserId: null,
  actorRole: null,
  actorLabel: "system sweep",
} as const;

/**
 * Record one audit event without ever breaking the primary action:
 * a failed append is logged and reported by the false return instead
 * of being silently swallowed, so tests and operators can see it.
 */
export async function recordAuditEvent(
  repository: AuditRepository | undefined,
  input: AuditEventInput,
): Promise<boolean> {
  const store = repository ?? auditRepository;
  try {
    await store.append({ id: randomUUID(), ...input });
    return true;
  } catch (error) {
    console.error(`Audit event ${input.action} could not be recorded.`, error);
    return false;
  }
}
