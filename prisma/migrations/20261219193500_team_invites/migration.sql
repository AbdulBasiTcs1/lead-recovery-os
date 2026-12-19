-- Team management: one time invites, client viewer scope on memberships,
-- and audit actions for invite and membership changes. Only the SHA-256
-- hash of an invite token is stored, never the plain link.
ALTER TYPE "AgencyAuditAction" ADD VALUE 'team_invite_created';
ALTER TYPE "AgencyAuditAction" ADD VALUE 'team_invite_revoked';
ALTER TYPE "AgencyAuditAction" ADD VALUE 'team_member_joined';
ALTER TYPE "AgencyAuditAction" ADD VALUE 'team_member_removed';
ALTER TYPE "AgencyAuditAction" ADD VALUE 'team_member_role_changed';

CREATE TYPE "TeamInviteStatus" AS ENUM ('pending', 'accepted', 'revoked');

ALTER TABLE "memberships" ADD COLUMN "clientIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "team_invites" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "TeamRole" NOT NULL,
    "clientIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "tokenHash" TEXT NOT NULL,
    "invitedByUserId" TEXT NOT NULL,
    "status" "TeamInviteStatus" NOT NULL DEFAULT 'pending',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_invites_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "team_invites_tokenHash_key" ON "team_invites"("tokenHash");
CREATE INDEX "team_invites_agencyId_status_idx" ON "team_invites"("agencyId", "status");
-- One pending invite per email across all agencies, matching the API rule.
CREATE UNIQUE INDEX "team_invites_pending_email_key" ON "team_invites"("email") WHERE "status" = 'pending';

ALTER TABLE "team_invites" ADD CONSTRAINT "team_invites_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
