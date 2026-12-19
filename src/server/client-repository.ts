import type { ClientLocation } from "../domain/clients";

/**
 * Persistence boundary for client locations. Every method is tenant
 * scoped by agency id, and names are unique per agency case
 * insensitively, so one agency can never list or collide with another
 * agency's clients. The Prisma implementation must keep this contract.
 */
export interface ClientRepository {
  list(agencyId: string): Promise<readonly ClientLocation[]>;
  /** Returns null when a client with the same name already exists in the agency. */
  create(client: ClientLocation): Promise<ClientLocation | null>;
}

export class InMemoryClientRepository implements ClientRepository {
  // Keyed by agency plus id: two agencies may both have a client with
  // the same name derived id, and neither may overwrite the other.
  private readonly clients = new Map<string, ClientLocation>();

  async list(agencyId: string): Promise<readonly ClientLocation[]> {
    return [...this.clients.values()]
      .filter((client) => client.agencyId === agencyId)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async create(client: ClientLocation): Promise<ClientLocation | null> {
    const wanted = client.name.trim().toLowerCase();
    for (const existing of this.clients.values()) {
      if (existing.agencyId === client.agencyId && existing.name.trim().toLowerCase() === wanted) {
        return null;
      }
    }
    this.clients.set(`${client.agencyId.length}:${client.agencyId}:${client.id}`, client);
    return client;
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryClientRepository?: InMemoryClientRepository;
};

export const clientRepository: ClientRepository =
  globalForRepository.leadRecoveryClientRepository ?? new InMemoryClientRepository();

if (process.env.NODE_ENV !== "production") {
  globalForRepository.leadRecoveryClientRepository =
    clientRepository as InMemoryClientRepository;
}
