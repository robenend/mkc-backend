import { randomBytes } from 'node:crypto';
import { decrypt, encrypt } from './crypto';

describe('crypto', () => {
  const key = randomBytes(32);

  it('round-trips text', () => {
    const secret = 'Please pray for my family — ጸሎት';
    const enc = encrypt(secret, key);
    expect(enc).not.toContain('family');
    expect(decrypt(enc, key)).toBe(secret);
  });

  it('uses a fresh IV each time', () => {
    expect(encrypt('same', key)).not.toBe(encrypt('same', key));
  });

  it('rejects tampered data', () => {
    const parts = encrypt('hello', key).split(':');
    parts[3] = Buffer.from('jello').toString('base64');
    expect(() => decrypt(parts.join(':'), key)).toThrow();
  });

  it('rejects the wrong key', () => {
    expect(() => decrypt(encrypt('hello', key), randomBytes(32))).toThrow();
  });
});
