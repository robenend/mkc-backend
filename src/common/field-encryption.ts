import { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { config } from '../config';
import { decrypt, encrypt } from './crypto';

/**
 * Columns encrypted before they reach the database and decrypted when read back, so the rest of the
 * code works with plain values. The database only ever holds "enc1:…" text for them, which means it
 * cannot search, sort or add them up: use the helpers in encrypted-query.ts for that.
 *
 * Applies to top-level `data` (create, update, upsert, …Many). Do not write these models through
 * another model's nested `create`/`update`; assertQueryable below rejects it.
 */
export const ENCRYPTED_FIELDS: Record<string, readonly string[]> = {
  Person: ['fullName', 'birthDate', 'phone', 'telegramPhone', 'email', 'area', 'address', 'maritalStatus', 'occupation', 'baptismChurch', 'previousChurch', 'notes'],
  Donation: ['amount', 'donorName', 'donorEmail', 'donorPhone', 'providerRef', 'note'],
  Application: ['fullName', 'phone', 'email'],
  ApplicationDocument: ['fileName'],
  Submission: ['name', 'email', 'phone', 'subject'],
  // Staff accounts. Sign-in finds the account by `emailHash` (see lookupHash).
  User: ['name', 'email'],
  LoginEvent: ['email', 'ip', 'userAgent'],
  // Shown on the website when published, but stored encrypted all the same.
  StaffMember: ['name', 'position', 'bio', 'photoUrl', 'photoAlt', 'email', 'phone'],
  Speaker: ['name', 'title', 'affiliation', 'bio', 'photoUrl'],
  // The library's records. The files themselves are public website files.
  Media: ['filename', 'alt', 'folder', 'url', 'storageKey'],
  // These repeat names and amounts from the records above.
  AuditLog: ['summary', 'changes'],
  Notification: ['title', 'body'],
  StudyGuest: ['name'],
  BotRegistration: ['data'],
  // Repeats staff details from the records above.
  Translation: ['fields'],
};

/** Encrypted columns that hold JSON rather than text. */
const JSON_FIELDS = new Set(['AuditLog.changes', 'Translation.fields']);

const PREFIX = 'enc1:';

export const isSealed = (v: unknown): v is string => typeof v === 'string' && v.startsWith(PREFIX);

/**
 * A keyed one-way hash, for finding a record by an encrypted value that must match exactly (sign-in
 * emails). Encryption gives a different result every time, so it cannot be looked up; this can.
 */
export function lookupHash(field: string, value: string): string {
  const key = createHmac('sha256', config.dataEncryptionKey).update(`lookup:${field}`).digest();
  return createHmac('sha256', key).update(value.trim().toLowerCase()).digest('hex');
}
export const emailHash = (email: string) => lookupHash('User.email', email);

/** Hash columns that follow an encrypted column, given the plain values being written. */
export function lookupColumns(model: string, plain: Record<string, unknown>): Record<string, string> {
  return model === 'User' && typeof plain.email === 'string' ? { emailHash: emailHash(plain.email) } : {};
}

export function sealValue(model: string, field: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (JSON_FIELDS.has(`${model}.${field}`)) return PREFIX + encrypt(JSON.stringify(value));
  return PREFIX + encrypt(value instanceof Date ? value.toISOString() : String(value));
}

export function openValue(model: string, field: string, value: unknown): unknown {
  if (!isSealed(value)) return value; // not converted yet (see scripts/encrypt-existing.ts)
  const json = JSON_FIELDS.has(`${model}.${field}`);
  try {
    const plain = decrypt(value.slice(PREFIX.length));
    return json ? JSON.parse(plain) : plain;
  } catch {
    return json ? null : '[unable to decrypt]';
  }
}

/** Relation fields of each model: field name → related model. */
const RELATIONS = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [m.name, new Map(m.fields.filter((f) => f.kind === 'object').map((f) => [f.name, f.type]))]),
);

function sealData(model: string, data: unknown): unknown {
  if (Array.isArray(data)) return data.map((d) => sealData(model, d));
  if (!data || typeof data !== 'object') return data;
  const out: Record<string, unknown> = { ...data, ...lookupColumns(model, data as Record<string, unknown>) };
  for (const f of ENCRYPTED_FIELDS[model] ?? []) if (f in out) out[f] = sealValue(model, f, out[f]);
  for (const [f, related] of RELATIONS.get(model) ?? []) {
    const nested = out[f] as Record<string, unknown> | undefined;
    if (nested && ENCRYPTED_FIELDS[related] && ['create', 'createMany', 'update', 'updateMany', 'upsert', 'connectOrCreate'].some((k) => k in nested)) {
      throw new Error(`Write ${related} directly, not through ${model}.${f}: its private fields would be stored unencrypted`);
    }
  }
  return out;
}

/** Decrypts a query result in place, following included relations. */
export function openResult(model: string, value: unknown): unknown {
  if (Array.isArray(value)) {
    for (const v of value) openResult(model, v);
  } else if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    for (const f of ENCRYPTED_FIELDS[model] ?? []) if (f in row) row[f] = openValue(model, f, row[f]);
    for (const [f, related] of RELATIONS.get(model) ?? []) if (row[f]) openResult(related, row[f]);
  }
  return value;
}

/** Whether a field, or a dotted path through relations such as "speaker.name", is encrypted. */
export function isEncryptedPath(model: string, path: string): boolean {
  const [head, ...rest] = path.split('.');
  if (!rest.length) return !!ENCRYPTED_FIELDS[model]?.includes(head);
  const related = RELATIONS.get(model)?.get(head);
  return !!related && isEncryptedPath(related, rest.join('.'));
}

const isNullCheck = (v: unknown) =>
  v === null || v === undefined || (typeof v === 'object' && Object.entries(v as object).every(([k, x]) => (k === 'not' || k === 'equals') && x === null));

/** Filtering or sorting on ciphertext silently gives wrong results, so make it an error instead. */
export function assertQueryable(model: string, clause: unknown, kind: 'where' | 'orderBy'): void {
  if (Array.isArray(clause)) return clause.forEach((c) => assertQueryable(model, c, kind));
  if (!clause || typeof clause !== 'object') return;
  for (const [key, v] of Object.entries(clause)) {
    if (['AND', 'OR', 'NOT', 'is', 'isNot', 'some', 'every', 'none'].includes(key)) assertQueryable(model, v, kind);
    else if (ENCRYPTED_FIELDS[model]?.includes(key)) {
      if (v !== undefined && (kind === 'orderBy' || !isNullCheck(v))) throw new Error(`${model}.${key} is encrypted: the database cannot use it in ${kind}`);
    } else {
      const related = RELATIONS.get(model)?.get(key);
      if (related) assertQueryable(related, v, kind);
    }
  }
}

export const fieldEncryption = Prisma.defineExtension({
  name: 'field-encryption',
  query: {
    $allModels: {
      async $allOperations({ model, args, query }) {
        const a = { ...(args as Record<string, unknown>) };
        assertQueryable(model, a.where, 'where');
        assertQueryable(model, a.orderBy, 'orderBy');
        for (const key of ['data', 'create', 'update']) if (a[key]) a[key] = sealData(model, a[key]);
        return openResult(model, await query(a as typeof args)) as any;
      },
    },
  },
});
