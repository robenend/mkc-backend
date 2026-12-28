-- Staff emails are encrypted; accounts are found by a keyed hash instead. The hash is filled in by
-- dist/scripts/encrypt-existing.js, which runs after migrations and before the API starts.
DROP INDEX "User_email_key";
ALTER TABLE "User" ADD COLUMN "emailHash" TEXT;
CREATE UNIQUE INDEX "User_emailHash_key" ON "User"("emailHash");

-- Indexes on encrypted text are no use.
DROP INDEX "Media_storageKey_key";
DROP INDEX "Media_folder_idx";
