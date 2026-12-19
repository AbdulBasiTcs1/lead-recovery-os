import type { Lead } from "../domain/types";

/**
 * Persistence boundary for leads. Every method is tenant scoped: the
 * agency id is part of each lookup, so a lead from another agency is
 * indistinguishable from a lead that does not exist. The Prisma
 * implementation must keep the same contract and the same composite
 * tenant keys described in prisma/schema.prisma.
 */
export interface LeadRepository {
  findByIdempotencyKey(agencyId: string, key: string): Promise<Lead | null>;
  create(lead: Lead, idempotencyKey: string): Promise<Lead>;
  getById(agencyId: string, leadId: string): Promise<Lead | null>;
  /** Returns null when the lead is missing or belongs to another agency. */
  update(agencyId: string, lead: Lead): Promise<Lead | null>;
  list(agencyId: string): Promise<readonly Lead[]>;
  /**
   * Every agency with stored leads, sorted. Server side only: the
   * interval sweep runner uses it to visit each tenant in turn. It is
   * never exposed through an API response.
   */
  listAgencyIds(): Promise<readonly string[]>;
}

function scopedKey(agencyId: string, key: string): string {
  return `${agencyId.length}:${agencyId}:${key}`;
}

/**
 * Demo persistence boundary. Data lives in process memory and resets
 * when the server restarts. Tenant isolation rules already apply here,
 * so swapping in Postgres later does not change caller behaviour.
 */
export class InMemoryLeadRepository implements LeadRepository {
  private readonly leads = new Map<string, Lead>();
  private readonly idempotencyKeys = new Map<string, string>();

  async findByIdempotencyKey(agencyId: string, key: string): Promise<Lead | null> {
    const leadId = this.idempotencyKeys.get(scopedKey(agencyId, key));
    if (!leadId) {
      return null;
    }
    const lead = this.leads.get(leadId) ?? null;
    return lead !== null && lead.agencyId === agencyId ? lead : null;
  }

  async create(lead: Lead, idempotencyKey: string): Promise<Lead> {
    const existing = await this.findByIdempotencyKey(lead.agencyId, idempotencyKey);
    if (existing) {
      return existing;
    }
    this.leads.set(lead.id, lead);
    this.idempotencyKeys.set(scopedKey(lead.agencyId, idempotencyKey), lead.id);
    return lead;
  }

  async getById(agencyId: string, leadId: string): Promise<Lead | null> {
    const lead = this.leads.get(leadId) ?? null;
    return lead !== null && lead.agencyId === agencyId ? lead : null;
  }

  async update(agencyId: string, lead: Lead): Promise<Lead | null> {
    const existing = await this.getById(agencyId, lead.id);
    if (existing === null || lead.agencyId !== agencyId) {
      return null;
    }
    this.leads.set(lead.id, lead);
    return lead;
  }

  async list(agencyId: string): Promise<readonly Lead[]> {
    return [...this.leads.values()].filter((lead) => lead.agencyId === agencyId);
  }

  async listAgencyIds(): Promise<readonly string[]> {
    return [...new Set([...this.leads.values()].map((lead) => lead.agencyId))].sort();
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryRepository?: InMemoryLeadRepository;
};

export const leadRepository: LeadRepository =
  globalForRepository.leadRecoveryRepository ?? new InMemoryLeadRepository();

// Always register on globalThis, production included. Next.js can load
// this module in more than one bundle (route handlers, instrumentation),
// and every copy must share the one in memory store or the automatic
// sweep would scan an empty repository while the API writes elsewhere.
globalForRepository.leadRecoveryRepository = leadRepository as InMemoryLeadRepository;
