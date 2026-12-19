/**
 * Registered workspace users created through signup. Like the rest of
 * the live data today, records live in process memory and reset on
 * server restart, and the UI says so honestly. The Prisma schema
 * already carries Agency, User and Membership for the persistence
 * slice; this interface is the contract that implementation must keep.
 *
 * Passwords are only ever stored as scrypt hashes. Plain passwords
 * never enter this store.
 */

export interface RegisteredUser {
  readonly id: string;
  readonly email: string;
  readonly agencyId: string;
  readonly agencyName: string;
  readonly role: "agency_admin";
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
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryUserRepository?: InMemoryUserRepository;
};

export const userRepository: UserRepository =
  globalForRepository.leadRecoveryUserRepository ?? new InMemoryUserRepository();

// Always register on globalThis, production included, so every Next.js
// bundle copy (signup route, login route) shares the one in memory
// store. Without this a signed up user could not sign back in.
globalForRepository.leadRecoveryUserRepository =
  userRepository as InMemoryUserRepository;
