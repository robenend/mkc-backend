-- Amounts and birth dates become text so they can hold encrypted values. Existing values are kept as they
-- are here and encrypted by dist/scripts/encrypt-existing.js, which runs after migrations.
ALTER TABLE "Donation" ALTER COLUMN "amount" TYPE TEXT USING trim_scale("amount")::text;
ALTER TABLE "Person" ALTER COLUMN "birthDate" TYPE TEXT USING to_char("birthDate", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

-- Indexes on encrypted text are no use.
DROP INDEX "Person_fullName_idx";
DROP INDEX "Person_phone_idx";
