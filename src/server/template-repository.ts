import type { AgencyTemplate } from "../domain/templates";

/**
 * Persistence boundary for agency templates. Every method is tenant
 * scoped by agency id, and names are unique per agency case
 * insensitively. The Prisma implementation must keep this contract.
 */
export interface TemplateRepository {
  list(agencyId: string): Promise<readonly AgencyTemplate[]>;
  /** Returns null when a template with the same name exists in the agency. */
  create(template: AgencyTemplate): Promise<AgencyTemplate | null>;
  /** Returns the deleted template, or null when it is not in the agency. */
  delete(agencyId: string, id: string): Promise<AgencyTemplate | null>;
}

export class InMemoryTemplateRepository implements TemplateRepository {
  private readonly templates = new Map<string, AgencyTemplate>();

  private key(agencyId: string, id: string): string {
    return `${agencyId.length}:${agencyId}:${id}`;
  }

  async list(agencyId: string): Promise<readonly AgencyTemplate[]> {
    return [...this.templates.values()]
      .filter((template) => template.agencyId === agencyId)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async create(template: AgencyTemplate): Promise<AgencyTemplate | null> {
    const wanted = template.name.trim().toLowerCase();
    for (const existing of this.templates.values()) {
      if (existing.agencyId === template.agencyId && existing.name.trim().toLowerCase() === wanted) {
        return null;
      }
    }
    this.templates.set(this.key(template.agencyId, template.id), template);
    return template;
  }

  async delete(agencyId: string, id: string): Promise<AgencyTemplate | null> {
    const existing = this.templates.get(this.key(agencyId, id));
    if (existing === undefined || existing.agencyId !== agencyId) return null;
    this.templates.delete(this.key(agencyId, id));
    return existing;
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryTemplateRepository?: InMemoryTemplateRepository;
};

export const templateRepository: TemplateRepository =
  globalForRepository.leadRecoveryTemplateRepository ?? new InMemoryTemplateRepository();

// Always register on globalThis, production included, so every Next.js
// bundle copy shares the one in memory store.
globalForRepository.leadRecoveryTemplateRepository =
  templateRepository as InMemoryTemplateRepository;
