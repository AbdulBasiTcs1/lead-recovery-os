import type { AgencyRecoveryRule } from "../domain/recovery-rules";

/**
 * Persistence boundary for agency recovery rules. Every method is tenant
 * scoped by agency id, and names are unique per agency case
 * insensitively. The Prisma implementation must keep this contract.
 */
export interface RuleRepository {
  list(agencyId: string): Promise<readonly AgencyRecoveryRule[]>;
  /** The agency default rule applied at lead intake, or null. */
  getDefault(agencyId: string): Promise<AgencyRecoveryRule | null>;
  /** Returns null when a rule with the same name exists in the agency. */
  create(rule: AgencyRecoveryRule): Promise<AgencyRecoveryRule | null>;
  /** Returns the deleted rule, or null when it is not in the agency. */
  delete(agencyId: string, id: string): Promise<AgencyRecoveryRule | null>;
}

export class InMemoryRuleRepository implements RuleRepository {
  private readonly rules = new Map<string, AgencyRecoveryRule>();

  private key(agencyId: string, id: string): string {
    return `${agencyId.length}:${agencyId}:${id}`;
  }

  async list(agencyId: string): Promise<readonly AgencyRecoveryRule[]> {
    return [...this.rules.values()]
      .filter((rule) => rule.agencyId === agencyId)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getDefault(agencyId: string): Promise<AgencyRecoveryRule | null> {
    for (const rule of this.rules.values()) {
      if (rule.agencyId === agencyId && rule.isDefault) return rule;
    }
    return null;
  }

  async create(rule: AgencyRecoveryRule): Promise<AgencyRecoveryRule | null> {
    const wanted = rule.name.trim().toLowerCase();
    for (const existing of this.rules.values()) {
      if (existing.agencyId === rule.agencyId && existing.name.trim().toLowerCase() === wanted) {
        return null;
      }
    }
    if (rule.isDefault) {
      // One default per agency: demote the previous default in the
      // same agency only. Other agencies keep their own default.
      for (const [key, existing] of this.rules) {
        if (existing.agencyId === rule.agencyId && existing.isDefault) {
          this.rules.set(key, { ...existing, isDefault: false });
        }
      }
    }
    this.rules.set(this.key(rule.agencyId, rule.id), rule);
    return rule;
  }

  async delete(agencyId: string, id: string): Promise<AgencyRecoveryRule | null> {
    const existing = this.rules.get(this.key(agencyId, id));
    if (existing === undefined || existing.agencyId !== agencyId) return null;
    this.rules.delete(this.key(agencyId, id));
    return existing;
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryRuleRepository?: InMemoryRuleRepository;
};

export const ruleRepository: RuleRepository =
  globalForRepository.leadRecoveryRuleRepository ?? new InMemoryRuleRepository();

// Always register on globalThis, production included, so every Next.js
// bundle copy shares the one in memory store.
globalForRepository.leadRecoveryRuleRepository = ruleRepository as InMemoryRuleRepository;
