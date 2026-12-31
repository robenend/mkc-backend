/**
 * Encrypts private fields saved before field encryption was added (see common/field-encryption.ts).
 * Safe to run again: rows already encrypted are skipped. Runs on every deploy, after migrations.
 *   npm run data:encrypt
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { ENCRYPTED_FIELDS, isSealed, lookupColumns, openValue, sealValue } from '../common/field-encryption';

const BATCH = 200;

async function main() {
  if (!process.env.DATA_ENCRYPTION_KEY) throw new Error('DATA_ENCRYPTION_KEY is not set');
  const prisma = new PrismaClient(); // the plain client: sees values exactly as stored
  try {
    for (const [model, fields] of Object.entries(ENCRYPTED_FIELDS)) {
      const delegate = (prisma as any)[model[0].toLowerCase() + model.slice(1)];
      const key = Prisma.dmmf.datamodel.models.find((m) => m.name === model)!.fields.find((f) => f.isId)!.name; // mostly "id"
      let cursor: string | undefined;
      let converted = 0;
      let skipped = 0;
      for (;;) {
        const rows: Record<string, any>[] = await delegate.findMany({ take: BATCH, orderBy: { [key]: 'asc' }, ...(cursor ? { cursor: { [key]: cursor }, skip: 1 } : {}) });
        if (!rows.length) break;
        cursor = rows[rows.length - 1][key];
        const updates = rows.flatMap((row) => {
          const todo = fields.filter((f) => row[f] !== null && !isSealed(row[f]));
          if (!todo.length) return [];
          const data: Record<string, unknown> = lookupColumns(model, Object.fromEntries(todo.map((f) => [f, row[f]])));
          for (const f of todo) {
            data[f] = sealValue(model, f, row[f]);
            if (JSON.stringify(openValue(model, f, data[f])) !== JSON.stringify(row[f])) throw new Error(`${model}.${f} did not survive a round trip; nothing in this batch was changed`);
          }
          // Keep "last updated" as it was, and skip rows somebody edited in the meantime.
          const where = 'updatedAt' in row ? { [key]: row[key], updatedAt: row.updatedAt } : { [key]: row[key] };
          return [delegate.updateMany({ where, data: 'updatedAt' in row ? { ...data, updatedAt: row.updatedAt } : data })];
        });
        const done: { count: number }[] = await prisma.$transaction(updates);
        const n = done.reduce((sum, r) => sum + r.count, 0);
        converted += n;
        skipped += updates.length - n;
      }
      console.log(`${model}: ${converted} encrypted`);
      if (skipped) throw new Error(`${skipped} ${model} records changed while they were being converted. Run this again.`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e: Error) => {
  console.error(`Could not encrypt existing data: ${e.message}`);
  process.exit(1);
});
