import { createHash } from "node:crypto";
import type { LeadSource } from "../domain/lead-sources";

/**
 * Persistence boundary for lead sources. The stored record carries the
 * SHA-256 hash of the webhook API key; the public LeadSource shape
 * never does, and the full key is returned exactly once at creation.
 * Every management method is tenant scoped by agency id. The one
 * exception is findByKeyHash, used by webhook intake: the key itself
 * is the credential, and its hash resolves the owning agency and
 * client on the server, never from the request payload. The Prisma
 * implementation must keep this contract.
 */
export interface StoredLeadSource extends LeadSource {
  readonly keyHash: string;
}

export interface LeadSourceRepository {
  list(agencyId: string): Promise<readonly LeadSource[]>;
  /** Returns null when an active source with the same name exists for the client. */
  create(source: StoredLeadSource): Promise<LeadSource | null>;
  findByKeyHash(keyHash: string): Promise<StoredLeadSource | null>;
  markUsed(id: string, now: number): Promise<void>;
  /** Idempotent. Returns null when the source is outside the agency. */
  revoke(agencyId: string, id: string, now: number): Promise<LeadSource | null>;
}

/** Hash a presented or newly generated API key for storage and lookup. */
export function hashLeadSourceKey(apiKey: string): string {
  return createHash("sha256").update(apiKey, "utf8").digest("hex");
}

function toPublic(source: StoredLeadSource): LeadSource {
  return {
    id: source.id,
    agencyId: source.agencyId,
    clientId: source.clientId,
    clientName: source.clientName,
    name: source.name,
    kind: source.kind,
    keyPrefix: source.keyPrefix,
    defaultOwner: source.defaultOwner,
    escalationTarget: source.escalationTarget,
    slaMinutes: source.slaMinutes,
    createdAt: source.createdAt,
    lastUsedAt: source.lastUsedAt,
    revokedAt: source.revokedAt,
  };
}

export class InMemoryLeadSourceRepository implements LeadSourceRepository {
  private readonly sources = new Map<string, StoredLeadSource>();

  async list(agencyId: string): Promise<readonly LeadSource[]> {
    return [...this.sources.values()]
      .filter((source) => source.agencyId === agencyId)
      .sort(
        (a, b) =>
          a.clientName.localeCompare(b.clientName) ||
          a.name.localeCompare(b.name) ||
          a.createdAt - b.createdAt,
      )
      .map(toPublic);
  }

  async create(source: StoredLeadSource): Promise<LeadSource | null> {
    const wanted = source.name.trim().toLowerCase();
    for (const existing of this.sources.values()) {
      if (
        existing.agencyId === source.agencyId &&
        existing.clientId === source.clientId &&
        existing.revokedAt === null &&
        existing.name.trim().toLowerCase() === wanted
      ) {
        return null;
      }
    }
    this.sources.set(source.id, source);
    return toPublic(source);
  }

  async findByKeyHash(keyHash: string): Promise<StoredLeadSource | null> {
    for (const source of this.sources.values()) {
      if (source.keyHash === keyHash) {
        return source;
      }
    }
    return null;
  }

  async markUsed(id: string, now: number): Promise<void> {
    const source = this.sources.get(id);
    if (source && source.revokedAt === null) {
      this.sources.set(id, { ...source, lastUsedAt: now });
    }
  }

  async revoke(agencyId: string, id: string, now: number): Promise<LeadSource | null> {
    const source = this.sources.get(id);
    if (!source || source.agencyId !== agencyId) {
      return null;
    }
    if (source.revokedAt !== null) {
      return toPublic(source);
    }
    const revoked = { ...source, revokedAt: now };
    this.sources.set(id, revoked);
    return toPublic(revoked);
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryLeadSourceRepository?: InMemoryLeadSourceRepository;
};

export const leadSourceRepository: LeadSourceRepository =
  globalForRepository.leadRecoveryLeadSourceRepository ?? new InMemoryLeadSourceRepository();

// Always register on globalThis, production included. Next.js can load
// this module in more than one bundle (route handlers, instrumentation),
// and every copy must share the one in memory store or the automatic
// sweep would scan an empty repository while the API writes elsewhere.
globalForRepository.leadRecoveryLeadSourceRepository =
  leadSourceRepository as InMemoryLeadSourceRepository;
