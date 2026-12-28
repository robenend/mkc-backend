import { normalizePhone } from '../applications/applications.controller';
import { churchDay, formatChurchTime } from '../common/time';
import { sessionTimes } from './sessions';

describe('class session generation', () => {
  it('creates weekly sessions in church time (UTC+3)', () => {
    // 2026-12-22 is a Tuesday. Tuesdays and Thursdays at 18:00 for two weeks.
    const times = sessionTimes([{ day: 2, start: '18:00', end: '19:30' }, { day: 4, start: '18:00' }], '2026-12-22', '2027-01-02', new Date(0));
    expect(times.map((t) => t.startsAt.toISOString())).toEqual([
      '2026-12-22T15:00:00.000Z',
      '2026-12-24T15:00:00.000Z',
      '2026-12-29T15:00:00.000Z',
      '2026-12-31T15:00:00.000Z',
    ]);
    expect(times[0].endsAt?.toISOString()).toBe('2026-12-22T16:30:00.000Z');
    expect(times[1].endsAt).toBeNull();
    expect(formatChurchTime(times[0].startsAt)).toBe('Tue 22 Dec, 6:00 PM');
  });

  it('skips sessions before "from" and defaults to 12 weeks without an end date', () => {
    const all = sessionTimes([{ day: 0, start: '10:00' }], '2026-12-20', null, new Date(0));
    expect(all).toHaveLength(12);
    const later = sessionTimes([{ day: 0, start: '10:00' }], '2026-12-20', null, new Date('2027-01-01T00:00:00Z'));
    expect(later[0].startsAt.toISOString()).toBe('2027-01-03T07:00:00.000Z');
  });

  it('reads the church-local weekday near midnight', () => {
    // 22:30 UTC on Tuesday is already Wednesday 01:30 in Addis Ababa.
    expect(churchDay(new Date('2026-12-22T22:30:00Z'))).toEqual({ date: '2026-12-23', weekday: 3 });
  });
});

describe('phone matching', () => {
  it('treats local and international forms as the same number', () => {
    expect(normalizePhone('0911 22 33 44')).toBe('911223344');
    expect(normalizePhone('+251 911-223344')).toBe('911223344');
    expect(normalizePhone(null)).toBe('');
  });
});
