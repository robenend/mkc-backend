-- CreateEnum
CREATE TYPE "StudyStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "StudyRelease" AS ENUM ('WEEKLY', 'ANYTIME');

-- CreateEnum
CREATE TYPE "StudyItemKind" AS ENUM ('LESSON', 'QUIZ');

-- AlterTable
ALTER TABLE "Person" ADD COLUMN     "telegramPhone" TEXT;

-- CreateTable
CREATE TABLE "StudyClass" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "imageUrl" TEXT,
    "status" "StudyStatus" NOT NULL DEFAULT 'DRAFT',
    "release" "StudyRelease" NOT NULL DEFAULT 'WEEKLY',
    "startsOn" TIMESTAMP(3),
    "passPercent" INTEGER NOT NULL DEFAULT 70,
    "selfJoin" BOOLEAN NOT NULL DEFAULT false,
    "leaderId" TEXT,
    "outlineAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudyClass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudyWeek" (
    "id" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,

    CONSTRAINT "StudyWeek_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudyItem" (
    "id" TEXT NOT NULL,
    "weekId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "StudyItemKind" NOT NULL,
    "title" TEXT NOT NULL,
    "passage" TEXT,
    "body" TEXT,
    "videoUrl" TEXT,
    "fileUrl" TEXT,
    "questions" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "StudyItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudyMember" (
    "id" TEXT NOT NULL,
    "classId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "status" "EnrollmentStatus" NOT NULL DEFAULT 'ENROLLED',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "lastActiveAt" TIMESTAMP(3),
    "notifiedWeek" INTEGER NOT NULL DEFAULT 0,
    "remindedAt" TIMESTAMP(3),

    CONSTRAINT "StudyMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudyProgress" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "doneAt" TIMESTAMP(3),
    "bestScore" INTEGER,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudyProgress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StudyClass_leaderId_idx" ON "StudyClass"("leaderId");

-- CreateIndex
CREATE INDEX "StudyWeek_classId_position_idx" ON "StudyWeek"("classId", "position");

-- CreateIndex
CREATE INDEX "StudyItem_weekId_position_idx" ON "StudyItem"("weekId", "position");

-- CreateIndex
CREATE INDEX "StudyMember_personId_idx" ON "StudyMember"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "StudyMember_classId_personId_key" ON "StudyMember"("classId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "StudyProgress_memberId_itemId_key" ON "StudyProgress"("memberId", "itemId");

-- AddForeignKey
ALTER TABLE "StudyClass" ADD CONSTRAINT "StudyClass_leaderId_fkey" FOREIGN KEY ("leaderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyWeek" ADD CONSTRAINT "StudyWeek_classId_fkey" FOREIGN KEY ("classId") REFERENCES "StudyClass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyItem" ADD CONSTRAINT "StudyItem_weekId_fkey" FOREIGN KEY ("weekId") REFERENCES "StudyWeek"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyMember" ADD CONSTRAINT "StudyMember_classId_fkey" FOREIGN KEY ("classId") REFERENCES "StudyClass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyMember" ADD CONSTRAINT "StudyMember_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyProgress" ADD CONSTRAINT "StudyProgress_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "StudyMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyProgress" ADD CONSTRAINT "StudyProgress_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "StudyItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

