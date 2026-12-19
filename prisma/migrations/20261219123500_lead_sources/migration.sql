-- Lead sources: one webhook API key per client channel.
-- Only the SHA-256 hash of the key is stored, never the key itself.
CREATE TYPE "LeadSourceKind" AS ENUM ('website_form', 'missed_call', 'instagram_dm', 'google_ads', 'crm_webhook');

CREATE TABLE "lead_sources" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "LeadSourceKind" NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "defaultOwner" TEXT NOT NULL,
    "escalationTarget" TEXT NOT NULL,
    "slaMinutes" INTEGER NOT NULL DEFAULT 5,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_sources_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "lead_sources_keyHash_key" ON "lead_sources"("keyHash");
CREATE UNIQUE INDEX "lead_sources_agencyId_id_key" ON "lead_sources"("agencyId", "id");
CREATE INDEX "lead_sources_agencyId_clientId_idx" ON "lead_sources"("agencyId", "clientId");

ALTER TABLE "lead_sources" ADD CONSTRAINT "lead_sources_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lead_sources" ADD CONSTRAINT "lead_sources_agencyId_clientId_fkey"
    FOREIGN KEY ("agencyId", "clientId") REFERENCES "client_locations"("agencyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
