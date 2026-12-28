import { groupAmounts, matchesText, orderKeys, selectPaths, sortByField, sortByKeys, amountText } from './encrypted-query';
import { assertQueryable, emailHash, ENCRYPTED_FIELDS, isEncryptedPath, isSealed, lookupColumns, openResult, openValue, sealValue } from './field-encryption';
import { Prisma } from '@prisma/client';

describe('field encryption', () => {
  it('names only columns that exist and can hold encrypted text', () => {
    for (const [model, fields] of Object.entries(ENCRYPTED_FIELDS)) {
      const m = Prisma.dmmf.datamodel.models.find((x) => x.name === model)!;
      for (const f of fields) expect(['String', 'Json']).toContain(m.fields.find((x) => x.name === f)?.type);
    }
  });

  it('round-trips text, dates and JSON, and leaves empty values alone', () => {
    const sealed = sealValue('Person', 'fullName', 'አበበ ከበደ');
    expect(isSealed(sealed)).toBe(true);
    expect(String(sealed)).not.toContain('አበበ');
    expect(openValue('Person', 'fullName', sealed)).toBe('አበበ ከበደ');
    expect(openValue('Person', 'birthDate', sealValue('Person', 'birthDate', new Date('1990-05-01')))).toBe('1990-05-01T00:00:00.000Z');
    const changes = { phone: { from: null, to: '0911' } };
    expect(openValue('AuditLog', 'changes', sealValue('AuditLog', 'changes', changes))).toEqual(changes);
    expect(sealValue('Person', 'phone', null)).toBeNull();
  });

  it('encrypts text that already looks encrypted, so typed text cannot pose as ciphertext', () => {
    expect(openValue('Person', 'notes', sealValue('Person', 'notes', 'enc1:hello'))).toBe('enc1:hello');
  });

  it('decrypts through included relations and leaves other fields alone', () => {
    const row = { id: 'm1', person: { fullName: sealValue('Person', 'fullName', 'Sara'), stage: 'MEMBER' } };
    expect(openResult('ClassMember', [row])).toEqual([{ id: 'm1', person: { fullName: 'Sara', stage: 'MEMBER' } }]);
  });

  it('refuses to filter or sort on encrypted columns, except for empty checks', () => {
    expect(() => assertQueryable('Person', { AND: [{ OR: [{ fullName: { contains: 'a' } }] }] }, 'where')).toThrow('encrypted');
    expect(() => assertQueryable('ClassMember', { person: { fullName: 'asc' } }, 'orderBy')).toThrow('encrypted');
    expect(() => assertQueryable('ClassMember', { person: { phone: '1' } }, 'where')).toThrow('encrypted');
    expect(() => assertQueryable('Person', { phone: { not: null }, email: null, stage: 'MEMBER' }, 'where')).not.toThrow();
  });
});

describe('lookup hashes', () => {
  it('finds the same account however the email is typed, without revealing it', () => {
    expect(emailHash(' Pastor@Example.org')).toBe(emailHash('pastor@example.org'));
    expect(emailHash('other@example.org')).not.toBe(emailHash('pastor@example.org'));
    expect(emailHash('pastor@example.org')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is written together with the email, and only for staff accounts', () => {
    expect(lookupColumns('User', { email: 'a@b.org' })).toEqual({ emailHash: emailHash('a@b.org') });
    expect(lookupColumns('User', { name: 'A' })).toEqual({});
    expect(lookupColumns('Person', { email: 'a@b.org' })).toEqual({});
  });
});

describe('encrypted queries', () => {
  it('sorts by several keys and by related records', () => {
    const rows = [{ sortOrder: 10, name: 'a' }, { sortOrder: 2, name: 'B' }, { sortOrder: 2, name: 'a' }];
    expect(sortByKeys(rows, orderKeys([{ sortOrder: 'asc' }, { name: 'asc' }]))).toEqual([rows[2], rows[1], rows[0]]);
    expect(orderKeys([{ speaker: { name: 'desc' } }, { id: 'asc' }])).toEqual([['speaker.name', 'desc'], ['id', 'asc']]);
    const sermons = [{ speaker: null }, { speaker: { name: 'Z' } }, { speaker: { name: 'b' } }];
    expect(sortByKeys(sermons, [['speaker.name', 'asc']])).toEqual([sermons[2], sermons[1], sermons[0]]);
    expect(selectPaths(['id', 'speaker.name', 'speaker.guest'])).toEqual({ id: true, speaker: { select: { name: true, guest: true } } });
    expect([isEncryptedPath('Sermon', 'speaker.name'), isEncryptedPath('Sermon', 'title')]).toEqual([true, false]);
  });

  it('searches without regard to case', () => {
    expect(matchesText({ a: 'Sara Bekele', b: null }, ['a', 'b'], 'BEK')).toBe(true);
    expect(matchesText({ a: 'Sara', b: null }, ['a', 'b'], 'null')).toBe(false);
  });

  it('sorts amounts by size and keeps empty values last', () => {
    const rows = [{ v: '1000' }, { v: null }, { v: '99.5' }];
    expect(sortByField(rows, 'v', 'asc', true).map((r) => r.v)).toEqual(['99.5', '1000', null]);
    expect(sortByField(rows, 'v', 'desc', true).map((r) => r.v)).toEqual([null, '1000', '99.5']);
  });

  it('adds up to the cent, per group, and never hides an unreadable amount', () => {
    const rows = [{ amount: '0.1', currency: 'ETB' }, { amount: '0.2', currency: 'ETB' }, { amount: '5', currency: 'USD' }];
    expect(groupAmounts(rows, ['currency'])).toEqual([{ currency: 'ETB', count: 2, amount: 0.3 }, { currency: 'USD', count: 1, amount: 5 }]);
    expect(() => groupAmounts([{ amount: '[unable to decrypt]', currency: 'ETB' }], ['currency'])).toThrow('decrypted');
    expect(amountText(1e12)).toBe('1000000000000');
    expect(amountText(10.005)).toMatch(/^10(\.01)?$/);
  });
});
