-- Invited (guest) preachers: a flag, their title, and the church or ministry they come from.
ALTER TABLE "Speaker" ADD COLUMN "title" TEXT;
ALTER TABLE "Speaker" ADD COLUMN "guest" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Speaker" ADD COLUMN "affiliation" TEXT;
