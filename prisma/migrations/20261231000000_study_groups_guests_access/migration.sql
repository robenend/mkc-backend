-- CreateEnum
CREATE TYPE "StudyAccess" AS ENUM ('INVITED', 'REGISTER', 'EVERYONE');

-- AlterEnum
ALTER TYPE "StudyStatus" ADD VALUE 'ARCHIVED';

-- AlterTable
ALTER TABLE "StudyClass" ADD COLUMN "access" "StudyAccess" NOT NULL DEFAULT 'INVITED';
UPDATE "StudyClass" SET "access" = 'REGISTER' WHERE "selfJoin";
ALTER TABLE "StudyClass" DROP COLUMN "selfJoin";

-- AlterTable
ALTER TABLE "StudyMember" ADD COLUMN     "guestId" TEXT,
ALTER COLUMN "personId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "StudyGuest" (
    "id" TEXT NOT NULL,
    "telegramId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT,
    "stopped" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudyGuest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeopleGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PeopleGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupMember" (
    "groupId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GroupMember_pkey" PRIMARY KEY ("groupId","personId")
);

-- CreateTable
CREATE TABLE "StudyClassGroup" (
    "classId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,

    CONSTRAINT "StudyClassGroup_pkey" PRIMARY KEY ("classId","groupId")
);

-- CreateIndex
CREATE UNIQUE INDEX "StudyGuest_telegramId_key" ON "StudyGuest"("telegramId");

-- CreateIndex
CREATE UNIQUE INDEX "PeopleGroup_name_key" ON "PeopleGroup"("name");

-- CreateIndex
CREATE INDEX "GroupMember_personId_idx" ON "GroupMember"("personId");

-- CreateIndex
CREATE INDEX "StudyClassGroup_groupId_idx" ON "StudyClassGroup"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "StudyMember_classId_guestId_key" ON "StudyMember"("classId", "guestId");

-- AddForeignKey
ALTER TABLE "StudyMember" ADD CONSTRAINT "StudyMember_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "StudyGuest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "PeopleGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyClassGroup" ADD CONSTRAINT "StudyClassGroup_classId_fkey" FOREIGN KEY ("classId") REFERENCES "StudyClass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudyClassGroup" ADD CONSTRAINT "StudyClassGroup_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "PeopleGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

