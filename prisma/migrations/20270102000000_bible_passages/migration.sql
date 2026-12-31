-- CreateTable
CREATE TABLE "BiblePassage" (
    "id" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "parts" JSONB NOT NULL,
    "checkedAt" TIMESTAMP(3),
    "checkedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BiblePassage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BiblePassage_lang_ref_key" ON "BiblePassage"("lang", "ref");

