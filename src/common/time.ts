/**
 * The church's local time. Ethiopia is UTC+3 all year (no daylight saving), so class times such as
 * "18:00" are stored as that local time converted to UTC.
 */
export const CHURCH_TIME_ZONE = process.env.CHURCH_TIME_ZONE ?? 'Africa/Addis_Ababa';
export const CHURCH_UTC_OFFSET = process.env.CHURCH_UTC_OFFSET ?? '+03:00';

/** "2026-12-24" + "18:00" in church time → Date. */
export function churchDateTime(date: string, time: string): Date {
  return new Date(`${date}T${time}:00${CHURCH_UTC_OFFSET}`);
}

/** The church-local calendar date (YYYY-MM-DD) and weekday (0 = Sunday) of an instant. */
export function churchDay(d: Date): { date: string; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: CHURCH_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { date: `${get('year')}-${get('month')}-${get('day')}`, weekday };
}

/**
 * "18:00" → "6:00 PM"; with an end, "6:00–7:30 PM" or "11:00 AM – 12:30 PM". Written the same in every
 * language: local words for the part of the day would read as the Ethiopian clock.
 */
export function clock12(start: string, end?: string | null): string {
  const read = (hhmm: string) => {
    const [h, m] = hhmm.split(':');
    return { clock: `${+h % 12 || 12}:${m}`, half: +h < 12 ? 'AM' : 'PM' };
  };
  const a = read(start);
  if (!end) return `${a.clock} ${a.half}`;
  const b = read(end);
  return a.half === b.half ? `${a.clock}–${b.clock} ${b.half}` : `${a.clock} ${a.half} – ${b.clock} ${b.half}`;
}

/** "Tue 24 Dec, 6:00 PM" in church time, for messages. */
export function formatChurchTime(d: Date): string {
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: CHURCH_TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short' }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: CHURCH_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `${day}, ${clock12(time)}`;
}

/** Adds whole days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
