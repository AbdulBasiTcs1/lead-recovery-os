-- Signup creates one agency and its first agency admin. The user
-- password hash column stores scrypt hashes only, never plain text.
ALTER TABLE "users" ADD COLUMN "passwordHash" TEXT;

ALTER TYPE "AgencyAuditAction" ADD VALUE 'workspace_created';
