-- CreateTable
CREATE TABLE "Translation" (
    "id" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "source" JSONB NOT NULL,
    "checked" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Translation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentLanguage" (
    "entity" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "lang" TEXT NOT NULL,

    CONSTRAINT "ContentLanguage_pkey" PRIMARY KEY ("entity","entityId")
);

-- CreateIndex
CREATE INDEX "Translation_entity_lang_checked_idx" ON "Translation"("entity", "lang", "checked");

-- CreateIndex
CREATE UNIQUE INDEX "Translation_entity_entityId_lang_key" ON "Translation"("entity", "entityId", "lang");

