-- Agency recovery rules: response target, early alert, escalation
-- target, maximum recovery attempts and optional quiet hours.
CREATE TABLE "recovery_rules" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slaMinutes" INTEGER NOT NULL DEFAULT 5,
    "alertBeforeMinutes" INTEGER NOT NULL DEFAULT 3,
    "escalationTarget" TEXT NOT NULL,
    "maxRecoveryAttempts" INTEGER NOT NULL DEFAULT 3,
    "quietHoursStart" TEXT,
    "quietHoursEnd" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recovery_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "recovery_rules_agencyId_id_key" ON "recovery_rules"("agencyId", "id");
CREATE UNIQUE INDEX "recovery_rules_agencyId_name_key" ON "recovery_rules"("agencyId", "name");
CREATE INDEX "recovery_rules_agencyId_idx" ON "recovery_rules"("agencyId");

ALTER TABLE "recovery_rules" ADD CONSTRAINT "recovery_rules_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
