import type { TeamRole } from "../domain/workspace";

/**
 * Registered workspace users created through signup or a team invite.
 * Like the rest of the live data today, records live in process memory
 * and reset on server restart, and the UI says so honestly. The Prisma
 * schema already carries Agency, User and Membership for the
 * persistence slice; this interface is the contract that
 * implementation must keep.
 *
 * Passwords are only ever stored as scrypt hashes. Plain passwords
 * never enter this store. Team methods are tenant scoped by agency id,
 * so one agency can never list, change or remove another agency user.
 */

export interface RegisteredUser {
  readonly id: string;
  readonly email: string;
  readonly agencyId: string;
  readonly agencyName: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
  readonly passwordHash: string;
  readonly createdAt: number;
}

export interface UserRepository {
  /**
   * Creates the user only when the email is still free. Returns null
   * when the email already exists, so two racing signups cannot both
   * claim one email.
   */
  create(user: RegisteredUser): Promise<RegisteredUser | null>;
  findByEmail(email: string): Promise<RegisteredUser | null>;
  /** Every registered user, for the login boundary only. Server side. */
  list(): Promise<readonly RegisteredUser[]>;
  /** Members of one agency only, oldest first. */
  listByAgency(agencyId: string): Promise<readonly RegisteredUser[]>;
  /** One member of the agency, or null for another agency user. */
  findInAgency(agencyId: string, userId: string): Promise<RegisteredUser | null>;
  /**
   * Changes role and client scope for a member of the agency. Returns
   * the updated user, or null when no such member exists.
   */
  updateRole(
    agencyId: string,
    userId: string,
    role: TeamRole,
    clientIds: readonly string[],
  ): Promise<RegisteredUser | null>;
  /** Removes a member of the agency. Returns the removed user or null. */
  remove(agencyId: string, userId: string): Promise<RegisteredUser | null>;
}

export class InMemoryUserRepository implements UserRepository {
  private readonly usersByEmail = new Map<string, RegisteredUser>();

  async create(user: RegisteredUser): Promise<RegisteredUser | null> {
    // Check and set with no await between them, so the claim is atomic
    // within this process.
    if (this.usersByEmail.has(user.email)) {
      return null;
    }
    this.usersByEmail.set(user.email, user);
    return user;
  }

  async findByEmail(email: string): Promise<RegisteredUser | null> {
    return this.usersByEmail.get(email) ?? null;
  }

  async list(): Promise<readonly RegisteredUser[]> {
    return [...this.usersByEmail.values()];
  }

  async listByAgency(agencyId: string): Promise<readonly RegisteredUser[]> {
    return [...this.usersByEmail.values()]
      .filter((user) => user.agencyId === agencyId)
      .sort((a, b) => a.createdAt - b.createdAt || a.email.localeCompare(b.email));
  }

  async findInAgency(agencyId: string, userId: string): Promise<RegisteredUser | null> {
    for (const user of this.usersByEmail.values()) {
      if (user.agencyId === agencyId && user.id === userId) return user;
    }
    return null;
  }

  async updateRole(
    agencyId: string,
    userId: string,
    role: TeamRole,
    clientIds: readonly string[],
  ): Promise<RegisteredUser | null> {
    const existing = await this.findInAgency(agencyId, userId);
    if (existing === null) return null;
    const updated: RegisteredUser = { ...existing, role, clientIds: [...clientIds] };
    this.usersByEmail.set(existing.email, updated);
    return updated;
  }

  async remove(agencyId: string, userId: string): Promise<RegisteredUser | null> {
    const existing = await this.findInAgency(agencyId, userId);
    if (existing === null) return null;
    this.usersByEmail.delete(existing.email);
    return existing;
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryUserRepository?: InMemoryUserRepository;
};

export const userRepository: UserRepository =
  globalForRepository.leadRecoveryUserRepository ?? new InMemoryUserRepository();

// Always register on globalThis, production included, so every Next.js
// bundle copy (signup route, login route, team routes) shares the one
// in memory store. Without this a signed up user could not sign back in.
globalForRepository.leadRecoveryUserRepository =
  userRepository as InMemoryUserRepository;
