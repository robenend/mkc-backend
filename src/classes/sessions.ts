import { z } from 'zod';
import { addDays, churchDateTime, churchDay } from '../common/time';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a valid time, e.g. 6:00 PM');

export const scheduleSchema = z
  .array(
    z.object({
      day: z.coerce.number().int().min(0).max(6),
      start: time,
      end: time.optional().nullable(),
      /** A different room for this weekly time (rare); otherwise the class's own place. */
      location: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().max(200).nullable().optional()),
    }),
  )
  .max(7)
  .default([]);

export type ScheduleSlot = z.infer<typeof scheduleSchema>[number];

/** Never generate more than a year of sessions at once. */
export const MAX_WEEKS = 52;
/** With no end date, sessions are generated this far ahead (and topped up later). */
export const DEFAULT_WEEKS = 12;

/**
 * Session times for a weekly schedule between two church-local dates (inclusive).
 * `from` limits generation to sessions starting at or after that instant.
 */
export function sessionTimes(
  schedule: ScheduleSlot[],
  startsOn: string,
  endsOn: string | null,
  from: Date,
): { startsAt: Date; endsAt: Date | null; location: string | null }[] {
  const last = endsOn ?? addDays(startsOn, DEFAULT_WEEKS * 7 - 1);
  const out: { startsAt: Date; endsAt: Date | null; location: string | null }[] = [];
  for (let date = startsOn, i = 0; date <= last && i < MAX_WEEKS * 7; date = addDays(date, 1), i++) {
    const weekday = churchDay(churchDateTime(date, '12:00')).weekday;
    for (const slot of schedule) {
      if (slot.day !== weekday) continue;
      const startsAt = churchDateTime(date, slot.start);
      if (startsAt < from) continue;
      const endsAt = slot.end ? churchDateTime(date, slot.end) : null;
      out.push({ startsAt, endsAt: endsAt && endsAt > startsAt ? endsAt : null, location: slot.location ?? null });
    }
  }
  return out.sort((a, b) => +a.startsAt - +b.startsAt);
}
