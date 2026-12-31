import * as M from './messages';
import { TelegramService, TgUpdate } from './telegram.service';

// Thursday 24 December 2026, 18:00–20:00 in Addis Ababa (UTC+3).
const start = new Date('2026-12-24T15:00:00Z');
const end = new Date('2026-12-24T17:00:00Z');
const now = new Date('2026-12-23T12:00:00Z');
const ctx = (lang: M.Lang): M.Ctx => ({ lang, church: 'Bole <MKC>', now });

describe('language resolution', () => {
  const all = { defaultLanguage: 'am', languages: ['en', 'am', 'om'] };
  it('uses the person’s own language when the church offers it', () => {
    expect(M.resolveLanguage('om', all)).toBe('om');
  });
  it('falls back to the church default', () => {
    expect(M.resolveLanguage(null, all)).toBe('am');
    expect(M.resolveLanguage('fr', all)).toBe('am');
  });
  it('ignores a language the church no longer offers', () => {
    expect(M.resolveLanguage('om', { defaultLanguage: 'en', languages: ['en', 'am'] })).toBe('en');
  });
  it('defaults to English without settings', () => {
    expect(M.resolveLanguage(null, undefined)).toBe('en');
    expect(M.resolveLanguage('am', null)).toBe('am');
  });
  it('reads Telegram language codes', () => {
    expect(M.fromTelegramLanguage('am')).toBe('am');
    expect(M.fromTelegramLanguage('en-US')).toBe('en');
    expect(M.fromTelegramLanguage('ru')).toBeNull();
    expect(M.fromTelegramLanguage(undefined)).toBeNull();
  });
});

describe('dates and times', () => {
  it('formats Oromo dates with Oromo names', () => {
    expect(M.formatDate(start, 'om', now)).toBe('Kamiisa, 24 Muddee');
    expect(M.formatDate(new Date('2027-01-05T15:00:00Z'), 'om', now)).toBe('Kibxata, 5 Amajjii 2027');
  });
  it('formats English and Amharic with Intl', () => {
    expect(M.formatDate(start, 'en', now)).toBe('Thursday 24 December');
    expect(M.formatDate(start, 'am', now)).toContain('ሐሙስ');
  });
  it('uses church time, 24-hour', () => {
    expect(M.formatTime(start, end)).toBe('6:00–8:00 PM');
    expect(M.formatTime(new Date('2026-12-24T21:30:00Z'))).toBe('12:30 AM');
    expect(M.formatTime(new Date('2026-12-24T08:00:00Z'), new Date('2026-12-24T09:30:00Z'))).toBe('11:00 AM – 12:30 PM');
  });
});

describe('Ethiopian dates and times', () => {
  const eth = (lang: M.Lang): M.Ctx => ({ ...ctx(lang), ethiopian: true });
  it('gives the Ethiopian date first and the international one in brackets', () => {
    expect(M.formatDate(start, 'en', now, true)).toBe('Thursday 15 Tahsas (24 December)');
    expect(M.formatDate(start, 'am', now, true)).toMatch(/^ሐሙስ፣ ታኅሣሥ 15 \(.+24.*\)$/);
    // Oromo month names are the same in both calendars, so the bracket is numeric.
    expect(M.formatDate(start, 'om', now, true)).toBe('Kamiisa, 15 Muddee (24/12/2026)');
  });
  it('handles new year, Pagume and the church-local day', () => {
    // 2027-09-11 is 6 Pagume 2019 (a leap year); the new year 2020 starts on 12 September.
    expect(M.formatDayMonth(new Date('2027-09-11T09:00:00Z'), 'en', now, true)).toBe('6 Pagume (11 September 2027)');
    expect(M.formatDayMonth(new Date('2027-09-12T09:00:00Z'), 'en', now, true)).toBe('1 Meskerem 2020 (12 September 2027)');
    // 22:00 UTC is already the next day in Addis Ababa.
    expect(M.formatDayMonth(new Date('2026-12-24T22:00:00Z'), 'en', now, true)).toBe('16 Tahsas (25 December)');
  });
  it.each([
    ['00:30', '6:30 at night'], ['05:59', '11:59 at night'], ['06:00', '12:00 in the morning'], ['07:00', '1:00 in the morning'],
    ['12:00', '6:00 in the afternoon'], ['18:00', '12:00 in the evening'], ['19:15', '1:15 in the evening'],
  ])('says %s on the Ethiopian clock', (time, said) => expect(M.ethiopianClock(time, null, 'en')).toBe(said));
  it('writes ranges, also across parts of the day', () => {
    expect(M.formatTime(start, end, 'en')).toBe('12:00–2:00 in the evening');
    expect(M.ethiopianClock('17:00', '19:00', 'en')).toBe('11:00 in the afternoon – 1:00 in the evening');
    expect(M.formatTime(start, end, 'am')).toBe('ምሽት 12:00–2:00');
  });
  it.each(M.LANGS)('is used and explained in every class message in %s', (lang) => {
    const c = eth(lang);
    const s = { className: 'Class', startsAt: start, endsAt: end };
    const slots = [{ day: 4, start: '18:00', end: '20:00' }];
    const staff = (change: M.ClassChange) => M.staffNotification(c, M.classChangeNote(lang, 'A', 'Class', change, now, true));
    for (const html of [
      M.sessionCancelled(c, s), M.sessionMoved(c, { className: 'Class', from: start, to: end }), M.roomChanged(c, s), M.sessionRestored(c, s), M.extraSession(c, s),
      M.newClassTimes(c, { className: 'Class', slots }), M.sessionReminder(c, s), staff({ kind: 'moved', startsAt: start, endsAt: end }), staff({ kind: 'times', slots }),
    ]) {
      expect(html).toContain(M.tr('ethiopianNote', lang));
      expect(html).toMatch(/12:00/);
      // Only the Ethiopian clock: no 24-hour time anywhere.
      expect(html).not.toMatch(/18:00|20:00/);
    }
    expect(M.sessionReminder(ctx(lang), s)).not.toContain(M.tr('ethiopianNote', lang));
  });
});

describe('message catalog', () => {
  const s = { className: 'Discipleship <1>', startsAt: start, endsAt: end, place: 'Hall & Room 2', topic: 'Prayer' };

  it.each(M.LANGS)('renders every class message in %s', (lang) => {
    const c = ctx(lang);
    const all = [
      M.sessionCancelled(c, s, 'Teacher is <ill>'),
      M.sessionMoved(c, { className: s.className, from: start, to: new Date(+start + 86400_000), place: s.place, note: 'n' }),
      M.roomChanged(c, { ...s, was: 'Old', place: null }),
      M.sessionRestored(c, s),
      M.extraSession(c, s),
      M.newClassTimes(c, { className: s.className, slots: [{ day: 2, start: '18:00', end: '20:00', location: 'A&B' }], next: { startsAt: start }, endsOn: new Date('2027-03-01T00:00:00Z'), place: s.place }),
      M.sessionReminder(c, s),
      M.welcome(c, 'Abebe <b>', 'person', true),
      M.help(c, 'Abebe'),
      M.help(c, null),
      M.stopped(c),
      M.linkExpired(c),
      M.languagePrompt(c, ['en', 'am', 'om']),
      M.languageSaved(c),
      M.testMessage(c, 'Pastor <X>'),
      M.staffNotification(c, M.classChangeNote(lang, 'Pastor <X>', s.className, { kind: 'moved', startsAt: start, endsAt: end })),
    ];
    for (const html of all) {
      // Header: emoji + bold title, then the church in italics.
      expect(html).toMatch(/^\S+ <b>[^<]+<\/b>\n<i>Bole &lt;MKC&gt;<\/i>/);
      // No raw user-entered markup leaks through.
      expect(html).not.toMatch(/<(1|ill|MKC|X)>|<b>'|& /);
      // Every tag is one Telegram supports.
      for (const tag of html.match(/<\/?([a-z]+)/g) ?? []) expect(['b', 'i', 's', 'blockquote']).toContain(tag.replace(/[</]/g, ''));
    }
    expect(all[0]).toContain('<blockquote>📝');
    expect(all[0]).toContain('Teacher is &lt;ill&gt;');
    expect(all[0]).toContain('📚 <b>Discipleship &lt;1&gt;</b>');
    expect(all[0]).toContain('📍 Hall &amp; Room 2');
  });

  it('writes in the recipient’s language', () => {
    expect(M.sessionCancelled(ctx('en'), s)).toContain('Class cancelled');
    expect(M.sessionCancelled(ctx('am'), s)).toContain('ክፍለ ጊዜው ተሰርዟል');
    expect(M.sessionCancelled(ctx('om'), s)).toContain('Yeroon barnootaa haqameera');
    expect(M.sessionCancelled(ctx('om'), s)).toContain('Kamiisa, 24 Muddee');
    expect(M.sessionReminder(ctx('en'), s)).toContain('<b>Tomorrow, 6:00 PM</b>');
    expect(M.sessionReminder(ctx('om'), s)).toContain('Boru');
  });

  it('translates known staff labels and keeps unknown ones', () => {
    expect(M.tr('newThing', 'om', { label: M.label('prayer request', 'om') })).toBe('Gaaffii kadhannaa haaraa');
    expect(M.tr('newThing', 'am', { label: M.label('prayer request', 'am') })).toBe('አዲስ የጸሎት ጥያቄ');
    expect(M.label('Something else', 'am')).toBe('Something else');
  });

  it('has a command menu in each language', () => {
    for (const l of M.LANGS) expect(M.commandList(l).map((c) => c.command)).toEqual(['start', 'learn', 'register', 'language', 'help', 'stop']);
  });
});

describe('bot conversation', () => {
  function setup(opts: { user?: any; person?: any; owner?: any; localization?: any; register?: any[]; study?: any } = {}) {
    const prisma: any = {
      user: {
        findUnique: jest.fn(async ({ where }: any) => (where.telegramLinkCode ? (opts.user ?? null) : (opts.owner ?? null))),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: opts.owner ? 1 : 0 })),
        findMany: jest.fn(async () => []),
      },
      person: {
        findUnique: jest.fn(async ({ where }: any) => (where.telegramLinkCode ? (opts.person ?? null) : null)),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 0 })),
        findMany: jest.fn(async () => opts.register ?? []),
      },
      studyGuest: { findUnique: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 0 })) },
      studyMember: { findFirst: jest.fn(async () => opts.study ?? null) },
    };
    const settings: any = { all: jest.fn(async () => ({ organization: { name: 'Bole MKC' }, localization: opts.localization ?? { defaultLanguage: 'en', languages: ['en', 'am', 'om'] } })) };
    const svc = new TelegramService(prisma, settings);
    // Never reach the real Bot API.
    const call = jest.spyOn(svc as any, 'call').mockResolvedValue({});
    const send = jest.spyOn(svc, 'send').mockResolvedValue(true);
    return { svc, prisma, call, send };
  }
  const msg = (text: string, language_code?: string): TgUpdate => ({ update_id: 1, message: { chat: { id: 1, type: 'private' }, from: { id: 1, language_code }, text } });

  it('links a person and takes the language from Telegram', async () => {
    const { svc, prisma, send } = setup({ person: { id: 'p1', fullName: 'Chaltu', language: null } });
    await svc.handleUpdate(msg('/start pabc', 'om'));
    expect(prisma.person.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ telegramChatId: '1', language: 'om' }) }));
    const [, html, markup] = send.mock.calls[0];
    expect(html).toContain('Baga nagaan dhuftan, Chaltu!');
    expect(markup?.keyboard?.flat().map((b) => b.callback_data)).toEqual(['lang:en', 'lang:am', 'lang:om']);
  });

  const contact = (phone_number: string, user_id: number): TgUpdate => ({ update_id: 1, message: { chat: { id: 1, type: 'private' }, from: { id: 1, language_code: 'am' }, contact: { phone_number, user_id } } });
  const register = [{ id: 'p1', fullName: 'Sara', phone: '0911000000', telegramPhone: '0922 000 000', language: null }];

  it('connects the person whose Telegram number was shared, and offers their lessons', async () => {
    const { svc, prisma, send } = setup({ register, study: { class: { title: 'Mark', startsOn: null } } });
    await svc.handleUpdate(contact('251922000000', 1));
    expect(prisma.person.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p1' }, data: expect.objectContaining({ telegramChatId: '1', language: 'am' }) }));
    expect(send.mock.calls[0][2]).toEqual({ sharePhone: false });
    expect(send.mock.calls.at(-1)![1]).toContain('Mark');
  });

  it('does not connect someone else’s contact, an unknown number or the main number of someone with another Telegram number', async () => {
    for (const [phone, sender] of [['251922000000', 2], ['251933000000', 1], ['251911000000', 1]] as const) {
      const { svc, prisma, send } = setup({ register });
      await svc.handleUpdate(contact(phone, sender));
      expect(prisma.person.update).not.toHaveBeenCalled();
      expect(send.mock.calls[0][2]?.sharePhone).toBeTruthy();
    }
  });

  it('keeps a language already chosen', async () => {
    const { svc, prisma, send } = setup({ user: { id: 'u1', name: 'Staff', language: 'am' } });
    await svc.handleUpdate(msg('/start uabc', 'en'));
    expect(prisma.user.update.mock.calls[0][0].data.language).toBeUndefined();
    expect(send.mock.calls[0][1]).toContain('እንኳን ደህና መጡ');
  });

  it('answers an expired link in the Telegram language', async () => {
    const { svc, send } = setup();
    await svc.handleUpdate(msg('/start nope', 'am'));
    expect(send.mock.calls[0][1]).toContain('ሊንኩ ጊዜው አልፏል');
  });

  it('saves a language button press and confirms in the new language', async () => {
    const { svc, prisma, call } = setup({ owner: { id: 'u1', name: 'Staff', language: 'en' } });
    await svc.handleUpdate({ update_id: 2, callback_query: { id: 'q', from: { id: 1 }, data: 'lang:am', message: { message_id: 9, chat: { id: 1, type: 'private' } } } });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({ where: { telegramChatId: '1' }, data: { language: 'am' } });
    expect(call).toHaveBeenCalledWith('answerCallbackQuery', expect.objectContaining({ callback_query_id: 'q' }));
    const edit = call.mock.calls.find((c) => c[0] === 'editMessageText')!;
    expect((edit[1] as any).text).toContain('አማርኛ');
  });

  it('groups recipients by language and builds once per language', async () => {
    const { svc, send } = setup({ localization: { defaultLanguage: 'am', languages: ['en', 'am', 'om'] } });
    jest.spyOn(svc, 'enabled', 'get').mockReturnValue(true);
    const build = jest.fn((c: M.Ctx) => `hello ${c.lang}`);
    const sent = await svc.sendLocalized([{ chatId: '1', language: 'om' }, { chatId: '2', language: null }, { chatId: '3', language: 'am' }], build);
    expect(sent).toBe(3);
    expect(build).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map((c) => [c[0], c[1]]).sort()).toEqual([['1', 'hello om'], ['2', 'hello am'], ['3', 'hello am']]);
  });
});
