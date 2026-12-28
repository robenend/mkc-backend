-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'REQUEST_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE 'REQUEST_ASSIGNED';
ALTER TYPE "NotificationType" ADD VALUE 'REQUEST_UPDATED';

-- AlterTable
ALTER TABLE "Submission" ADD COLUMN "assignedById" TEXT,
ADD COLUMN "assignedAt" TIMESTAMP(3),
ADD COLUMN "assignNoteEnc" TEXT;

-- AddForeignKey
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
