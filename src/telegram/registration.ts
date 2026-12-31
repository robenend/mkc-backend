import { CHURCH_TIME_ZONE } from '../common/time';
import { Ctx, escapeHtml, ETHIOPIAN_MONTHS, Lang, tr } from './messages';

/** Wording, layout and checks of the registration in the bot chat. No database here; see registration.service.ts. */

export const STEPS = ['fullName', 'gender', 'birthDate', 'phone', 'area'] as const;
export type Step = (typeof STEPS)[number];
export interface Draft {
  /** The language they chose for the questions. */
  lang?: Lang;
  fullName?: string;
  gender?: 'MALE' | 'FEMALE';
  /** YYYY-MM-DD in the international calendar, or null when skipped. */
  birthDate?: string | null;
  phone?: string;
  area?: string | null;
  /** Which calendar they type dates in. */
  calendar?: 'ethiopian' | 'international';
  /** Changing one answer from the summary: go back there afterwards. */
  editing?: boolean;
}

/** Telegram apps are for people of 13 and over; younger children are registered by a parent or the office. */
export const MIN_AGE = 13;

/** First name and father's name at least, letters only. */
export function cleanName(text: string): string | null {
  const name = text.replace(/\s+/g, ' ').trim();
  return name.length >= 5 && name.length <= 120 && /^[\p{L}\p{M}'’.\- ]+$/u.test(name) && name.split(' ').filter((w) => /\p{L}{2}/u.test(w)).length >= 2 ? name : null;
}

export function cleanPhone(text: string): string | null {
  const phone = text.trim();
  const digits = phone.replace(/\D/g, '').length;
  return /^\+?[\d\s()-]+$/.test(phone) && digits >= 9 && digits <= 15 ? phone.replace(/\s+/g, ' ') : null;
}

/** Ethiopian day, month and year → YYYY-MM-DD, or null when there is no such day. */
export function fromEthiopian(d: number, m: number, y: number): string | null {
  const last = m === 13 ? (y % 4 === 3 ? 6 : 5) : 30;
  if (m < 1 || m > 13 || d < 1 || d > last) return null;
  const julianDay = 1724221 + 365 * (y - 1) + Math.floor(y / 4) + 30 * m + d - 31;
  return new Date((julianDay - 2440588) * 86400_000).toISOString().slice(0, 10);
}

/** "15/3/2000" (day first) in the chosen calendar → YYYY-MM-DD, or null when it is not a possible birth date. */
export function readBirthDate(text: string, calendar: 'ethiopian' | 'international', now = new Date()): string | null {
  const m = text.trim().match(/^(\d{1,2})[\s./-]+(\d{1,2})[\s./-]+(\d{4})$/);
  if (!m) return null;
  const [d, month, y] = m.slice(1).map(Number);
  let iso: string | null;
  if (calendar === 'ethiopian') iso = fromEthiopian(d, month, y);
  else {
    const date = new Date(Date.UTC(y, month - 1, d));
    iso = date.getUTCMonth() === month - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
  }
  if (!iso) return null;
  const age = ageOn(iso, now);
  return age >= 0 && age <= 110 && iso <= now.toISOString().slice(0, 10) ? iso : null;
}

export function ageOn(iso: string, now = new Date()): number {
  const [y, m, d] = iso.split('-').map(Number);
  const before = now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d);
  return now.getUTCFullYear() - y - (before ? 1 : 0);
}

/** Both calendars, so a date typed in the wrong one is noticed: "15 Tahsas 2000 (24 December 2007)". */
export function bothDates(iso: string, lang: Lang): string {
  const date = new Date(`${iso}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-u-ca-ethiopic-nu-latn', { timeZone: CHURCH_TIME_ZONE, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(date);
  const get = (t: string) => parseInt(parts.find((p) => p.type === t)?.value ?? '', 10);
  const month = ETHIOPIAN_MONTHS[lang][get('month') - 1];
  const [y, m, d] = iso.split('-').map(Number);
  const other = lang === 'en' ? new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', dateStyle: 'long' }).format(date) : `${d}/${m}/${y}`;
  return `${lang === 'am' ? `${month} ${get('day')}` : `${get('day')} ${month}`} ${get('year')} (${other})`;
}

const LABEL: Record<Step, 'regName' | 'regGender' | 'regBirth' | 'regPhone' | 'regArea'> = { fullName: 'regName', gender: 'regGender', birthDate: 'regBirth', phone: 'regPhone', area: 'regArea' };
const ICON: Record<Step, string> = { fullName: '👤', gender: '🧑', birthDate: '🎂', phone: '📱', area: '📍' };
export const labelOf = (step: Step, lang: Lang) => `${ICON[step]} ${tr(LABEL[step], lang)}`;

export function valueOf(step: Step, d: Draft, lang: Lang): string {
  if (step === 'gender') return d.gender ? tr(d.gender === 'MALE' ? 'regMale' : 'regFemale', lang) : '—';
  if (step === 'birthDate') return d.birthDate ? bothDates(d.birthDate, lang) : '—';
  return d[step] || '—';
}

/** One question: where they are, what is asked, and a hint. `error` comes first when the last answer could not be used. */
export function question(ctx: Ctx, step: Step, d: Draft, error?: string): string {
  const at = STEPS.indexOf(step);
  const dots = STEPS.map((_, i) => (i <= at ? '●' : '○')).join('');
  const ask = { fullName: 'regAskName', gender: 'regAskGender', birthDate: 'regAskBirth', phone: 'regAskPhone', area: 'regAskArea' } as const;
  const hint = {
    fullName: tr('regHintName', ctx.lang), gender: '', phone: tr('regHintPhone', ctx.lang), area: tr('regHintArea', ctx.lang),
    birthDate: tr(d.calendar === 'ethiopian' ? 'regHintBirthEt' : 'regHintBirthInt', ctx.lang),
  }[step];
  return [
    ...(error ? [`⚠️ ${escapeHtml(error)}`, ''] : []),
    `${d.editing ? '✏️' : '📝'} <b>${escapeHtml(tr('regTitle', ctx.lang))}</b>${d.editing ? '' : `   ${dots}  ${at + 1}/${STEPS.length}`}`,
    ...(at === 0 && !d.editing && !error ? [`<i>${escapeHtml(tr('regIntro', ctx.lang))}</i>`] : []),
    '',
    `${ICON[step]} <b>${escapeHtml(tr(ask[step], ctx.lang))}</b>`,
    ...(hint ? [`<i>${escapeHtml(hint)}</i>`] : []),
  ].join('\n');
}

/** What an answered question is reduced to, so the chat reads as a short list. */
export const answered = (step: Step, d: Draft, lang: Lang) => `✅ ${escapeHtml(tr(LABEL[step], lang))}: <b>${escapeHtml(valueOf(step, d, lang))}</b>`;

export function summary(ctx: Ctx, d: Draft): string {
  return [
    `📋 <b>${escapeHtml(tr('regCheck', ctx.lang))}</b>`,
    '',
    `<blockquote>${STEPS.map((s) => `${ICON[s]} ${escapeHtml(tr(LABEL[s], ctx.lang))}\n<b>${escapeHtml(valueOf(s, d, ctx.lang))}</b>`).join('\n')}</blockquote>`,
    '',
    `<i>${escapeHtml(tr('regCheckHint', ctx.lang))}</i>`,
  ].join('\n');
}
