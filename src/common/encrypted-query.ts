import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma.service';

/*
 * Search, sort and totals for encrypted columns. The database cannot do these on ciphertext, so the few
 * columns needed are loaded and decrypted here. Fine for a church's register and gifts (tens of thousands
 * of rows); narrow by date, status or branch in the database first.
 */

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Case-insensitive "contains" on any of the fields. */
export function matchesText(row: Record<string, any>, fields: readonly string[], q: string): boolean {
  const needle = q.toLowerCase();
  return fields.some((f) => String(row[f] ?? '').toLowerCase().includes(needle));
}

type SortKey = readonly [path: string, dir: 'asc' | 'desc'];

const at = (row: any, path: string) => path.split('.').reduce((v, k) => v?.[k], row) ?? null;

function compare(x: unknown, y: unknown, numeric: boolean): number {
  if (numeric || typeof x !== 'string' || typeof y !== 'string') return Number(x) - Number(y); // numbers, dates, booleans
  return collator.compare(x, y);
}

/** Sorts by several keys; dotted paths reach related records. Empty values come last ascending, first descending, as in Postgres. */
export function sortByKeys<T>(rows: T[], keys: readonly SortKey[], numeric = false): T[] {
  return [...rows].sort((a, b) => {
    for (const [path, dir] of keys) {
      const [x, y] = [at(a, path), at(b, path)];
      const d = x === null || y === null ? (x === y ? 0 : x === null ? 1 : -1) : compare(x, y, numeric);
      if (d) return dir === 'desc' ? -d : d;
    }
    return 0;
  });
}

/** Sorts text naturally and `numeric` values by size. */
export const sortByField = <T>(rows: T[], field: string, dir: 'asc' | 'desc', numeric = false) => sortByKeys(rows, [[field, dir]], numeric);

/** Prisma `orderBy` as sort keys: `[{ speaker: { name: 'asc' } }]` → `[['speaker.name', 'asc']]`. */
export function orderKeys(orderBy: object | object[]): SortKey[] {
  const walk = (o: object, prefix: string): SortKey[] =>
    Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[prefix + k, v as 'asc' | 'desc'] as const] : walk(v, `${prefix}${k}.`)));
  return (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) => walk(o, ''));
}

/** Prisma `select` that loads the given dotted paths. */
export function selectPaths(paths: readonly string[]): Record<string, any> {
  const select: Record<string, any> = {};
  for (const p of paths) {
    const [head, ...rest] = p.split('.');
    if (!rest.length) select[head] = true;
    else select[head] = { select: { ...select[head]?.select, ...selectPaths([rest.join('.')]) } };
  }
  return select;
}

/** Ids of speakers whose name contains the text, for searching sermons by preacher. */
export async function speakerIdsNamed(prisma: PrismaService, q: string): Promise<string[]> {
  const speakers = await prisma.speaker.findMany({ select: { id: true, name: true } });
  return speakers.filter((s) => matchesText(s, ['name'], q)).map((s) => s.id);
}

/** Loads one page of records by id, in the order of `ids`. */
export async function inIdOrder<T extends { id: string }>(ids: string[], load: (where: { id: { in: string[] } }) => Promise<T[]>): Promise<T[]> {
  if (!ids.length) return [];
  const byId = new Map((await load({ id: { in: ids } })).map((r) => [r.id, r]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** An amount as stored: at most two decimals, no exponent. */
export const amountText = (n: number) => String(Number(n.toFixed(2)));

/** Totals and counts of gifts, grouped by the given columns. */
export async function sumDonations(prisma: PrismaService, by: readonly ('currency' | 'campaignId' | 'status')[], where: Prisma.DonationWhereInput) {
  const rows = await prisma.donation.findMany({ where, select: { amount: true, currency: true, campaignId: true, status: true } });
  return groupAmounts(rows, by);
}

export function groupAmounts<T extends { amount: string }, K extends keyof T>(rows: T[], by: readonly K[]) {
  const groups = new Map<string, Pick<T, K> & { cents: number; count: number }>();
  for (const r of rows) {
    const key = JSON.stringify(by.map((k) => r[k]));
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { ...(Object.fromEntries(by.map((k) => [k, r[k]])) as Pick<T, K>), cents: 0, count: 0 }));
    const cents = Math.round(Number(r.amount) * 100);
    // Never report a total that silently leaves gifts out.
    if (!Number.isFinite(cents)) throw new Error('A gift amount could not be decrypted. Check DATA_ENCRYPTION_KEY.');
    g.cents += cents; // whole cents, so totals do not drift
    g.count += 1;
  }
  return [...groups.values()].map(({ cents, ...g }) => ({ ...g, amount: cents / 100 }));
}
