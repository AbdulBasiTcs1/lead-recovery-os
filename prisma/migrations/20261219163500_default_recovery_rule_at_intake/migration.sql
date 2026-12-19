-- Default recovery rule applied at lead intake.
ALTER TABLE "recovery_rules" ADD COLUMN "isDefault" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "recovery_rules_one_default_per_agency"
  ON "recovery_rules" ("agencyId") WHERE "isDefault";

-- Intake snapshot columns on leads.
ALTER TABLE "leads" ADD COLUMN "recoveryRuleName" TEXT;
ALTER TABLE "leads" ADD COLUMN "alertBeforeMinutes" INTEGER NOT NULL DEFAULT 3;
ALTER TABLE "leads" ADD COLUMN "maxRecoveryAttempts" INTEGER;
