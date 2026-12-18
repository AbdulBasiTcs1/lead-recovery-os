-- Lead Recovery OS initial schema.
-- Tenant isolation: composite (agency_id, id) foreign keys stop child
-- rows from referencing parents in another agency.

CREATE TYPE "TeamRole" AS ENUM ('agency_admin', 'operator', 'client_viewer');
CREATE TYPE "LeadStatus" AS ENUM ('awaiting_response', 'replied', 'booked', 'lost', 'opted_out');
CREATE TYPE "LeadSource" AS ENUM ('website_form', 'missed_call', 'instagram_dm', 'google_ads', 'crm_webhook', 'manual_demo');
CREATE TYPE "AuditEventType" AS ENUM ('lead_captured', 'owner_alerted', 'deadline_breached', 'escalated', 'recovery_sent', 'lead_replied', 'lead_booked', 'lead_lost', 'lead_opted_out');
CREATE TYPE "NotificationKind" AS ENUM ('owner_alert', 'escalation_alert');
CREATE TYPE "NotificationStatus" AS ENUM ('queued', 'sent', 'failed');

CREATE TABLE "agencies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agencies_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "TeamRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "memberships_agencyId_userId_key" ON "memberships"("agencyId", "userId");
CREATE INDEX "memberships_userId_idx" ON "memberships"("userId");

CREATE TABLE "client_locations" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "client_locations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "client_locations_agencyId_id_key" ON "client_locations"("agencyId", "id");
CREATE INDEX "client_locations_agencyId_idx" ON "client_locations"("agencyId");

CREATE TABLE "leads" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "leadName" TEXT NOT NULL,
    "enquiry" TEXT NOT NULL,
    "source" "LeadSource" NOT NULL,
    "sourceLabel" TEXT NOT NULL,
    "channelLabel" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "escalationTarget" TEXT NOT NULL,
    "status" "LeadStatus" NOT NULL DEFAULT 'awaiting_response',
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "deadlineAt" TIMESTAMP(3) NOT NULL,
    "alertedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "recoverySentAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "bookedAt" TIMESTAMP(3),
    "sequenceStep" INTEGER NOT NULL DEFAULT 0,
    "messageDraft" TEXT NOT NULL,
    "demo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "leads_agencyId_id_key" ON "leads"("agencyId", "id");
CREATE INDEX "leads_agencyId_status_deadlineAt_idx" ON "leads"("agencyId", "status", "deadlineAt");
CREATE INDEX "leads_agencyId_clientId_idx" ON "leads"("agencyId", "clientId");

CREATE TABLE "audit_events" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "type" "AuditEventType" NOT NULL,
    "actor" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "audit_events_agencyId_leadId_at_idx" ON "audit_events"("agencyId", "leadId", "at");

CREATE TABLE "notification_outbox" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "recipient" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'queued',
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "failReason" TEXT,
    CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "notification_outbox_agencyId_dedupeKey_key" ON "notification_outbox"("agencyId", "dedupeKey");
CREATE INDEX "notification_outbox_agencyId_status_createdAt_idx" ON "notification_outbox"("agencyId", "status", "createdAt");

CREATE TABLE "idempotency_keys" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "idempotency_keys_leadId_key" ON "idempotency_keys"("leadId");
CREATE UNIQUE INDEX "idempotency_keys_agencyId_key_key" ON "idempotency_keys"("agencyId", "key");

ALTER TABLE "memberships" ADD CONSTRAINT "memberships_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "client_locations" ADD CONSTRAINT "client_locations_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leads" ADD CONSTRAINT "leads_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leads" ADD CONSTRAINT "leads_agencyId_clientId_fkey"
    FOREIGN KEY ("agencyId", "clientId") REFERENCES "client_locations"("agencyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_agencyId_leadId_fkey"
    FOREIGN KEY ("agencyId", "leadId") REFERENCES "leads"("agencyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_outbox" ADD CONSTRAINT "notification_outbox_agencyId_leadId_fkey"
    FOREIGN KEY ("agencyId", "leadId") REFERENCES "leads"("agencyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_agencyId_leadId_fkey"
    FOREIGN KEY ("agencyId", "leadId") REFERENCES "leads"("agencyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
