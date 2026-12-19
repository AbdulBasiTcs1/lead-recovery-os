-- Client location defaults managed by signed in operators.
ALTER TABLE "client_locations" ADD COLUMN IF NOT EXISTS "defaultOwner" TEXT NOT NULL DEFAULT '';
ALTER TABLE "client_locations" ADD COLUMN IF NOT EXISTS "escalationTarget" TEXT NOT NULL DEFAULT '';
ALTER TABLE "client_locations" ADD COLUMN IF NOT EXISTS "slaMinutes" INTEGER NOT NULL DEFAULT 5;
CREATE UNIQUE INDEX IF NOT EXISTS "client_locations_agencyId_name_key" ON "client_locations"("agencyId", "name");
