-- AlterEnum
ALTER TYPE "ApplicationType" ADD VALUE 'REGISTRATION';

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "language" TEXT,
ADD COLUMN     "telegramChatId" TEXT;

-- CreateTable
CREATE TABLE "BotRegistration" (
    "chatId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "messageId" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BotRegistration_pkey" PRIMARY KEY ("chatId")
);

