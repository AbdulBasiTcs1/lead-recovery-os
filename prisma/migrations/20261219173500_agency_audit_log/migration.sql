-- Agency wide audit log. Append only in the app boundary. Key
-- material is never stored, only a short key prefix inside detail.
CREATE TYPE "AgencyAuditAction" AS ENUM (
  'lead_created_manual',
  'lead_created_webhook',
  'lead_status_changed',
  'sweep_alert_queued',
  'lead_escalated',
  'client_created',
  'lead_source_created',
  'lead_source_revoked',
  'template_created',
  'template_deleted',
  'recovery_rule_created',
  'recovery_rule_deleted'
);

CREATE TABLE "agency_audit_events" (
  "id" TEXT NOT NULL,
  "agencyId" TEXT NOT NULL,
  "action" "AgencyAuditAction" NOT NULL,
  "actorUserId" TEXT,
  "actorRole" TEXT,
  "actorLabel" TEXT NOT NULL,
  "subjectType" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  "subjectLabel" TEXT NOT NULL,
  "detail" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agency_audit_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "agency_audit_events_agencyId_createdAt_idx"
  ON "agency_audit_events" ("agencyId", "createdAt");

ALTER TABLE "agency_audit_events"
  ADD CONSTRAINT "agency_audit_events_agencyId_fkey"
  FOREIGN KEY ("agencyId") REFERENCES "agencies" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
