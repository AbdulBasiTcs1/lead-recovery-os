-- Agency message templates: approved fact placeholders only, human
-- approval of the exact rendered text always required.
CREATE TYPE "TemplateChannel" AS ENUM ('sms', 'email', 'sms_email');

CREATE TABLE "message_templates" (
    "id" TEXT NOT NULL,
    "agencyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "channel" "TemplateChannel" NOT NULL,
    "body" TEXT NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "message_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "message_templates_agencyId_id_key" ON "message_templates"("agencyId", "id");
CREATE UNIQUE INDEX "message_templates_agencyId_name_key" ON "message_templates"("agencyId", "name");
CREATE INDEX "message_templates_agencyId_idx" ON "message_templates"("agencyId");

ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_agencyId_fkey"
    FOREIGN KEY ("agencyId") REFERENCES "agencies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
