// Encryption for the seed scripts, in the same format as the API (src/common/crypto.ts and
// src/common/field-encryption.ts), which these scripts cannot import.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const key = () => {
  if (!process.env.DATA_ENCRYPTION_KEY && process.env.NODE_ENV === 'production') throw new Error('Set DATA_ENCRYPTION_KEY');
  return Buffer.from(process.env.DATA_ENCRYPTION_KEY || Buffer.alloc(32, 7).toString('base64'), 'base64');
};

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

/** A private column's stored value. */
export const seal = (plain: string | number) => `enc1:${encrypt(String(plain))}`;

/** Seals the named fields that have a value. */
export function sealFields<T extends Record<string, any>>(row: T, ...fields: (keyof T)[]): T {
  const out = { ...row };
  for (const f of fields) if (out[f] !== null && out[f] !== undefined) out[f] = seal(out[f]) as T[keyof T];
  return out;
}

export function open(v: string | null): string | null {
  if (!v?.startsWith('enc1:')) return v;
  const [, iv, tag, data] = v.slice(5).split(':').map((p) => Buffer.from(p, 'base64'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
}

/** Finds a staff account by email (User.emailHash). */
export function emailHash(email: string): string {
  const k = createHmac('sha256', key()).update('lookup:User.email').digest();
  return createHmac('sha256', k).update(email.trim().toLowerCase()).digest('hex');
}
