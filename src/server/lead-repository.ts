import type { Lead } from "../domain/types";

export interface LeadRepository {
  findByIdempotencyKey(key: string): Promise<Lead | null>;
  create(lead: Lead, idempotencyKey: string): Promise<Lead>;
  list(): Promise<readonly Lead[]>;
}

/**
 * Demo persistence boundary for the first slice.
 * Data lives in process memory and resets when the server restarts.
 * The interface is intentionally small so a Postgres and Prisma repository
 * can replace this implementation without changing the webhook service.
 */
export class InMemoryLeadRepository implements LeadRepository {
  private readonly leads = new Map<string, Lead>();
  private readonly idempotencyKeys = new Map<string, string>();

  async findByIdempotencyKey(key: string): Promise<Lead | null> {
    const leadId = this.idempotencyKeys.get(key);
    if (!leadId) {
      return null;
    }
    return this.leads.get(leadId) ?? null;
  }

  async create(lead: Lead, idempotencyKey: string): Promise<Lead> {
    const existing = await this.findByIdempotencyKey(idempotencyKey);
    if (existing) {
      return existing;
    }
    this.leads.set(lead.id, lead);
    this.idempotencyKeys.set(idempotencyKey, lead.id);
    return lead;
  }

  async list(): Promise<readonly Lead[]> {
    return [...this.leads.values()];
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryRepository?: InMemoryLeadRepository;
};

export const leadRepository: LeadRepository =
  globalForRepository.leadRecoveryRepository ?? new InMemoryLeadRepository();

if (process.env.NODE_ENV !== "production") {
  globalForRepository.leadRecoveryRepository = leadRepository as InMemoryLeadRepository;
}
