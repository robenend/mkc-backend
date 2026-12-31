import { ageOn, bothDates, cleanName, cleanPhone, fromEthiopian, question, readBirthDate, summary } from './registration';

const now = new Date('2026-12-31T09:00:00Z');

describe('registration answers', () => {
  it('converts Ethiopian dates', () => {
    expect(fromEthiopian(1, 1, 2019)).toBe('2026-09-11');
    expect(fromEthiopian(15, 4, 2000)).toBe('2007-12-25');
    expect(fromEthiopian(6, 13, 2011)).toBe('2019-09-11'); // Pagume 6 only in a leap year
    expect(fromEthiopian(6, 13, 2012)).toBeNull();
    expect(fromEthiopian(31, 2, 2010)).toBeNull();
  });
  it('agrees with the calendar used everywhere else, for every day of twenty years', () => {
    const f = new Intl.DateTimeFormat('en-u-ca-ethiopic-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });
    for (let t = Date.UTC(1995, 0, 1); t < Date.UTC(2015, 0, 1); t += 86400_000) {
      const get = Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, parseInt(p.value, 10)]));
      expect(fromEthiopian(get.day, get.month, get.year)).toBe(new Date(t).toISOString().slice(0, 10));
    }
  });
  it('reads a birth date in the ticked calendar and refuses impossible ones', () => {
    expect(readBirthDate('15/4/2000', 'ethiopian', now)).toBe('2007-12-25');
    expect(readBirthDate('24.12.2007', 'international', now)).toBe('2007-12-24');
    expect(readBirthDate(' 5 - 1 - 1999 ', 'international', now)).toBe('1999-01-05');
    for (const bad of ['31/2/2007', '2007', '1/1/2030', '1/1/1800', 'yesterday', '12/24/2007']) expect(readBirthDate(bad, 'international', now)).toBeNull();
  });
  it('knows the age on the day', () => {
    expect(ageOn('2013-12-31', now)).toBe(13);
    expect(ageOn('2014-01-01', now)).toBe(12);
  });
  it('wants a name and a father’s name, in letters', () => {
    expect(cleanName('  ሜሮን   ታደሰ ')).toBe('ሜሮን ታደሰ');
    expect(cleanName("Caaltuu Roobaa D’Silva")).toBe("Caaltuu Roobaa D’Silva");
    for (const bad of ['Meron', 'M T', '0911 223344', '<b>Me</b> Too', 'hi 👋 there']) expect(cleanName(bad)).toBeNull();
  });
  it('accepts phone numbers as people write them', () => {
    expect(cleanPhone('0911 22 33 44')).toBe('0911 22 33 44');
    expect(cleanPhone('+251911223344')).toBe('+251911223344');
    for (const bad of ['12345', 'call me', '0911-abc-333']) expect(cleanPhone(bad)).toBeNull();
  });
});

describe('registration messages', () => {
  it('shows both calendars and escapes what people wrote', () => {
    expect(bothDates('2007-12-24', 'en')).toBe('14 Tahsas 2000 (24 December 2007)');
    const html = summary({ lang: 'en', church: '' }, { fullName: 'A <b> B', gender: 'FEMALE', birthDate: null, phone: '0911', area: null });
    expect(html).toContain('A &lt;b&gt; B');
    expect(html).toContain('<b>—</b>');
  });
  it('says where they are', () => expect(question({ lang: 'am', church: '' }, 'phone', {})).toContain('●●●●○  4/5'));
});
