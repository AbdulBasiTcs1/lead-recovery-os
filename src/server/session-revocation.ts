/**
 * Session revocation for team changes. Session tokens are stateless
 * and live up to 8 hours, so removing a member or changing their role
 * records a revocation point here: any token for that user issued at
 * or before that millisecond stops working, and the member signs in again
 * under the new role. Entries expire with the longest token lifetime
 * and are pruned on write.
 *
 * Honest limit: this registry lives in the web server process, like
 * the rest of the live data today. A durable store arrives with the
 * persistence slice, and multi instance deployments need it there.
 */

const MAX_TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export class SessionRevocationRegistry {
  private readonly revokedBeforeByUserId = new Map<string, number>();

  /** Revokes every session for the user issued at or before nowMs. */
  revokeUserSessions(userId: string, nowMs: number): void {
    this.prune(nowMs);
    const existing = this.revokedBeforeByUserId.get(userId) ?? 0;
    this.revokedBeforeByUserId.set(userId, Math.max(existing, nowMs));
  }

  isRevoked(userId: string, issuedAtMs: number): boolean {
    const revokedBefore = this.revokedBeforeByUserId.get(userId);
    return revokedBefore !== undefined && issuedAtMs <= revokedBefore;
  }

  private prune(nowMs: number): void {
    for (const [userId, revokedBefore] of this.revokedBeforeByUserId) {
      if (revokedBefore + MAX_TOKEN_LIFETIME_MS < nowMs) {
        this.revokedBeforeByUserId.delete(userId);
      }
    }
  }
}

const globalForRegistry = globalThis as typeof globalThis & {
  leadRecoverySessionRevocation?: SessionRevocationRegistry;
};

export const sessionRevocation: SessionRevocationRegistry =
  globalForRegistry.leadRecoverySessionRevocation ?? new SessionRevocationRegistry();

// Always register on globalThis, production included, so every Next.js
// bundle copy checks and writes the one registry.
globalForRegistry.leadRecoverySessionRevocation = sessionRevocation;
