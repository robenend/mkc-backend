import { createHmac } from 'node:crypto';
import { matchTelegramPhone } from '../common/phone';
import { telegramUser } from './init-data';
import { grade, notReady, openWeeks, outlineSchema, Outline, studentView, weekOpensAt } from './rules';
import { mergeTexts } from '../translations/texts';
import { studyTexts, translateStudy } from './study.service';
import { dueMessage, isDaytime } from './study-reminders.service';

const TOKEN = '123:test';
const NOW = Date.parse('2027-01-10T09:00:00Z');
function signed(over: Record<string, string> = {}, token = TOKEN) {
  const data: Record<string, string> = { auth_date: String(NOW / 1000 - 60), query_id: 'q', signature: 'abc', user: JSON.stringify({ id: 987654321, first_name: 'ሳራ' }), ...over };
  const text = Object.entries(data).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  return new URLSearchParams({ ...data, hash: createHmac('sha256', key).update(text).digest('hex') });
}

describe('Mini App sign-in', () => {
  it('accepts data signed with the bot token', () => expect(telegramUser(signed().toString(), TOKEN, NOW)).toEqual({ id: '987654321', name: 'ሳራ', language: null }));
  it('rejects a changed user, another token, no token and no hash', () => {
    const forged = signed();
    forged.set('user', JSON.stringify({ id: 1 }));
    expect(telegramUser(forged.toString(), TOKEN, NOW)).toBeNull();
    expect(telegramUser(signed({}, 'other').toString(), TOKEN, NOW)).toBeNull();
    expect(telegramUser(signed({}, '').toString(), '', NOW)).toBeNull();
    expect(telegramUser('user=%7B%22id%22%3A1%7D', TOKEN, NOW)).toBeNull();
  });
  it('rejects old data', () => expect(telegramUser(signed({ auth_date: String(NOW / 1000 - 90_000) }).toString(), TOKEN, NOW)).toBeNull());
});

describe('weeks and order', () => {
  const c: Outline = { release: 'WEEKLY', startsOn: new Date('2027-01-04T00:00:00Z'), weeks: [{ id: 'w1', items: [{ id: 'a' }, { id: 'b' }] }, { id: 'w2', items: [{ id: 'c' }] }] };
  const at = (s: string) => new Date(s);
  it('opens a week every seven days, at midnight in Ethiopia', () => {
    expect(weekOpensAt(c, 1)?.toISOString()).toBe('2027-01-10T21:00:00.000Z');
    expect(openWeeks(c, at('2027-01-10T20:59:00Z'))).toBe(1);
    expect(openWeeks(c, at('2027-01-10T21:00:00Z'))).toBe(2);
    expect(openWeeks(c, at('2027-01-01T00:00:00Z'))).toBe(0);
  });
  it('opens lessons one after another, and holds back a week that has not started', () => {
    expect(studentView(c, new Set(), at('2027-01-05T00:00:00Z'))).toMatchObject({ nextId: 'a', percent: 0 });
    expect(studentView(c, new Set(['a']), at('2027-01-05T00:00:00Z')).weeks[0].items[1]).toEqual({ id: 'b', done: false, open: true });
    expect(studentView(c, new Set(['a', 'b']), at('2027-01-05T00:00:00Z'))).toMatchObject({ nextId: null, percent: 66, complete: false });
    expect(studentView(c, new Set(['a', 'b']), at('2027-01-12T00:00:00Z')).nextId).toBe('c');
    expect(studentView(c, new Set(['a', 'b', 'c']), at('2027-01-12T00:00:00Z')).complete).toBe(true);
  });
  it('keeps finished lessons open when a new one is added before them', () => {
    const v = studentView(c, new Set(['b']), at('2027-01-05T00:00:00Z'));
    expect(v.weeks[0].items.map((i) => i.open)).toEqual([true, true]);
    expect(v.nextId).toBe('a');
  });
  it('without weekly release only the start date holds it back', () => expect(openWeeks({ ...c, release: 'ANYTIME' }, at('2027-01-04T00:00:00Z'))).toBe(2));
});

describe('quizzes', () => {
  const q = (answer: number) => ({ id: `q${answer}`, text: 'x', options: ['a', 'b', 'c'], answer });
  it('marks answers against the pass mark', () => {
    expect(grade([q(0), q(1), q(2)], [0, 1, 0], 70)).toMatchObject({ correct: 2, score: 67, passed: false });
    expect(grade([q(0), q(1), q(2)], [0, 1, 0], 66)).toMatchObject({ passed: true });
    expect(grade([], [], 1).passed).toBe(false);
  });
  it('refuses a question without a valid right answer', () => {
    const outline = (answer: number) => ({ outlineAt: new Date(), weeks: [{ title: 'w', items: [{ kind: 'QUIZ', title: 't', questions: [q(answer)] }] }] });
    expect(outlineSchema.safeParse(outline(2)).success).toBe(true);
    expect(outlineSchema.safeParse(outline(3)).success).toBe(false);
  });
  it('says what is missing before a class can open', () => {
    expect(notReady([{ title: 'w', items: [] }])).toMatch(/at least one lesson/);
    expect(notReady([{ title: 'w', items: [{ kind: 'QUIZ', title: 'Check', questions: [] }] }])).toMatch(/Check/);
    expect(notReady([{ title: 'w', items: [{ kind: 'LESSON', title: 'L', questions: [] }] }])).toBeNull();
  });
});

describe('translated classes', () => {
  const make = () => ({ id: 'c', title: 'ማርቆስ', description: null, weeks: [{ id: 'w1', title: 'መጀመሪያ', summary: null, items: [
    { id: 'l1', title: 'ትምህርት', passage: 'ማርቆስ 1', body: 'ጽሑፍ', questions: [] },
    { id: 'z1', title: 'ፈተና', passage: null, body: null, questions: [{ id: 'q1', text: 'ማን?', options: ['ሀ', 'ለ'], answer: 1, explanation: null }] },
  ] }] });
  const fields = { title: 'Mark', 'items.l1.body': 'Text', 'items.l1.passage': 'Mark 1', 'questions.z1_q1.text': 'Who?', 'questions.z1_q1.options.0': 'A', 'questions.z1_q1.options.1': 'B' };
  const stored = mergeTexts('StudyClass', studyTexts(make()), fields, null, true);
  it('puts the texts in place and keeps the right answer', () => {
    const c: any = make();
    translateStudy(c, stored);
    expect(c.title).toBe('Mark');
    expect(c.weeks[0].title).toBe('መጀመሪያ');
    expect(c.weeks[0].items[0]).toMatchObject({ body: 'Text', passage: 'Mark 1' });
    expect(c.weeks[0].items[1].questions[0]).toMatchObject({ text: 'Who?', options: ['A', 'B'], answer: 1 });
  });
  it('shows the original of an answer that was changed or moved, but keeps prose', () => {
    const c: any = make();
    c.weeks[0].items[1].questions[0].options = ['ለ', 'ሀ'];
    c.weeks[0].items[0].body = 'ጽሑፍ።';
    c.weeks[0].items.reverse();
    translateStudy(c, stored);
    expect(c.weeks[0].items[0].questions[0].options).toEqual(['ለ', 'ሀ']);
    expect(c.weeks[0].items[1].body).toBe('Text');
  });
  it('works on a part of a class without adding to it', () => {
    const c: any = { id: 'c', title: 'ማርቆስ' };
    translateStudy(c, stored);
    expect(c).toEqual({ id: 'c', title: 'Mark' });
  });
});

describe('reminders', () => {
  const now = new Date(NOW);
  const ago = (d: number) => new Date(NOW - d * 86400_000);
  const m = { joinedAt: ago(10), lastActiveAt: ago(2), remindedAt: null, notifiedWeek: 1 };
  it('announces a new week once, and only nudges after quiet days', () => {
    expect(dueMessage(m, 2, true, 'WEEKLY', now)).toBe('week');
    expect(dueMessage(m, 2, false, 'WEEKLY', now)).toBeNull();
    expect(dueMessage({ ...m, notifiedWeek: 2 }, 2, true, 'WEEKLY', now)).toBeNull();
    expect(dueMessage({ ...m, lastActiveAt: ago(6) }, 1, true, 'WEEKLY', now)).toBe('nudge');
    expect(dueMessage({ ...m, lastActiveAt: ago(6), remindedAt: ago(1) }, 1, true, 'WEEKLY', now)).toBeNull();
    expect(dueMessage({ ...m, lastActiveAt: ago(6) }, 1, false, 'WEEKLY', now)).toBeNull();
    expect(dueMessage({ ...m, lastActiveAt: ago(40) }, 1, true, 'WEEKLY', now)).toBeNull();
  });
  it('stays quiet at night in Ethiopia', () => {
    expect(isDaytime(new Date('2027-01-10T05:00:00Z'))).toBe(true); // 8 AM
    expect(isDaytime(new Date('2027-01-10T17:00:00Z'))).toBe(false); // 8 PM
    expect(isDaytime(new Date('2027-01-10T00:00:00Z'))).toBe(false);
  });
});

describe('matching a shared phone number', () => {
  const people = [
    { id: 'mother', phone: '0911 22 33 44', telegramPhone: null },
    { id: 'son', phone: '0911223344', telegramPhone: '+251 922 00 00 00' },
    { id: 'other', phone: '0922000000', telegramPhone: null },
  ];
  const ids = (n: string) => matchTelegramPhone(people, n).map((p) => p.id);
  it('prefers a recorded Telegram number, then a main number without another Telegram number', () => {
    expect(ids('251922000000')).toEqual(['son']);
    expect(ids('+251911223344')).toEqual(['mother']);
    expect(ids('0933')).toEqual([]);
  });
});
