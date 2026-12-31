-- AlterTable
ALTER TABLE "Sermon" ADD COLUMN     "showViews" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "showViews" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "NewsPost" ADD COLUMN     "showViews" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ContentVisit" (
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "visitor" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "app" BOOLEAN NOT NULL DEFAULT false,
    "lang" TEXT,
    "views" INTEGER NOT NULL DEFAULT 1,
    "played" BOOLEAN NOT NULL DEFAULT false,
    "read" BOOLEAN NOT NULL DEFAULT false,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContentVisit_pkey" PRIMARY KEY ("entity","entityId","visitor","day")
);

-- CreateIndex
CREATE INDEX "ContentVisit_day_idx" ON "ContentVisit"("day");

