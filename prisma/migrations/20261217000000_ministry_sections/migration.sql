-- Ministry page sections, like the head office ministry pages.
ALTER TABLE "Ministry" ADD COLUMN "purpose" TEXT;
ALTER TABLE "Ministry" ADD COLUMN "history" TEXT;
ALTER TABLE "Ministry" ADD COLUMN "focusAreas" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Ministry" ADD COLUMN "meets" TEXT;
ALTER TABLE "Ministry" ADD COLUMN "contactEmail" TEXT;
