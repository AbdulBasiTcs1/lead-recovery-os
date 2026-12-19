import type { TeamRole } from "../domain/workspace";

/**
 * Pending team invites. An invite carries the agency, email, role and
 * client scope an admin chose, plus the SHA-256 hash of a one time
 * token. The plain token is shown once in the create response and
 * never stored, so reading this store cannot mint a join link. Like
 * the rest of the live data today, invites live in process memory and
 * reset on server restart. The Prisma schema carries TeamInvite for
 * the persistence slice; this interface is the contract it must keep.
 */

export interface TeamInvite {
  readonly id: string;
  readonly agencyId: string;
  readonly agencyName: string;
  readonly email: string;
  readonly role: TeamRole;
  readonly clientIds: readonly string[];
  readonly tokenHash: string;
  readonly invitedByUserId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly status: "pending" | "accepted" | "revoked";
}

export interface TeamInviteRepository {
  /**
   * Creates the invite only when no pending invite exists for that
   * email anywhere, so one email cannot hold two join links into two
   * agencies. Returns null on a clash.
   */
  create(invite: TeamInvite): Promise<TeamInvite | null>;
  /** Pending invites for one agency only, newest first. Expired ones excluded. */
  listPending(agencyId: string, nowMs: number): Promise<readonly TeamInvite[]>;
  /** Revokes a pending invite in the agency. Idempotent for a revoked one. */
  revoke(agencyId: string, inviteId: string): Promise<TeamInvite | null>;
  /** Pending, unexpired invite for a token hash, or null. Server side only. */
  findPendingByTokenHash(tokenHash: string, nowMs: number): Promise<TeamInvite | null>;
  /**
   * Marks a pending, unexpired invite accepted. Returns null when it
   * was revoked, expired or already accepted, so a join link works once.
   */
  consume(inviteId: string, nowMs: number): Promise<TeamInvite | null>;
}

export class InMemoryTeamInviteRepository implements TeamInviteRepository {
  private readonly invitesById = new Map<string, TeamInvite>();

  async create(invite: TeamInvite): Promise<TeamInvite | null> {
    for (const existing of this.invitesById.values()) {
      if (existing.status === "pending" && existing.email === invite.email) {
        return null;
      }
    }
    this.invitesById.set(invite.id, invite);
    return invite;
  }

  async listPending(agencyId: string, nowMs: number): Promise<readonly TeamInvite[]> {
    return [...this.invitesById.values()]
      .filter(
        (invite) =>
          invite.agencyId === agencyId &&
          invite.status === "pending" &&
          invite.expiresAt > nowMs,
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async revoke(agencyId: string, inviteId: string): Promise<TeamInvite | null> {
    const existing = this.invitesById.get(inviteId);
    if (existing === undefined || existing.agencyId !== agencyId) return null;
    if (existing.status === "accepted") return null;
    if (existing.status === "revoked") return existing;
    const revoked: TeamInvite = { ...existing, status: "revoked" };
    this.invitesById.set(inviteId, revoked);
    return revoked;
  }

  async findPendingByTokenHash(
    tokenHash: string,
    nowMs: number,
  ): Promise<TeamInvite | null> {
    for (const invite of this.invitesById.values()) {
      if (
        invite.tokenHash === tokenHash &&
        invite.status === "pending" &&
        invite.expiresAt > nowMs
      ) {
        return invite;
      }
    }
    return null;
  }

  async consume(inviteId: string, nowMs: number): Promise<TeamInvite | null> {
    const existing = this.invitesById.get(inviteId);
    if (
      existing === undefined ||
      existing.status !== "pending" ||
      existing.expiresAt <= nowMs
    ) {
      return null;
    }
    const accepted: TeamInvite = { ...existing, status: "accepted" };
    this.invitesById.set(inviteId, accepted);
    return accepted;
  }
}

const globalForRepository = globalThis as typeof globalThis & {
  leadRecoveryTeamInviteRepository?: InMemoryTeamInviteRepository;
};

export const teamInviteRepository: TeamInviteRepository =
  globalForRepository.leadRecoveryTeamInviteRepository ??
  new InMemoryTeamInviteRepository();

// Always register on globalThis, production included, so every Next.js
// bundle copy (team routes, accept invite route) shares the one store.
globalForRepository.leadRecoveryTeamInviteRepository =
  teamInviteRepository as InMemoryTeamInviteRepository;
