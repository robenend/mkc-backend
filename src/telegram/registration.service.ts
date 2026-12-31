import { Injectable, OnModuleInit } from '@nestjs/common';
import { encrypt } from '../common/crypto';
import { PrismaService } from '../prisma.service';
import { NotificationService } from '../notifications/notifications.service';
import { PERMISSIONS } from '../auth/permissions';
import { isLang, LANGS, LANGUAGE_NAMES, tr } from './messages';
import { ageOn, answered, cleanName, cleanPhone, Draft, labelOf, MIN_AGE, question, readBirthDate, Step, STEPS, summary } from './registration';
import { ChatHandler, ChatInput, InlineButton, TelegramService } from './telegram.service';

type At = Step | 'review' | 'change';
interface State { step: At; data: Draft; messageId: number | null }

const REVIEWERS = (Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]).filter((r) => PERMISSIONS[r].applications?.includes('update'));
/** A button's text in any language: people can switch language half way. */
const isButton = (text: string | undefined, key: 'regBack' | 'regCancel') => !!text && LANGS.some((l) => text.replace(/^[^\p{L}]+/u, '') === tr(key, l));

/** The conversation goes on in the language chosen at the first question. */
const inLanguage = (input: ChatInput, s: State): ChatInput => (s.data.lang ? { ...input, ctx: { ...input.ctx, lang: s.data.lang } } : input);
const calendarFor = (lang: string) => (lang === 'en' ? 'international' : 'ethiopian') as Draft['calendar'];

/**
 * Registering in the bot chat: one question at a time, with buttons where there is something to choose. The answers
 * wait under Applications until someone approves them; only then is the person in the register and connected.
 * The half-finished answers are kept (encrypted) in the database, so a restart of the server loses nothing.
 */
@Injectable()
export class RegistrationService implements OnModuleInit, ChatHandler {
  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
    private readonly notifications: NotificationService,
  ) {}

  onModuleInit() {
    this.telegram.registration = this;
  }

  private async load(chatId: string): Promise<State | null> {
    const row = await this.prisma.botRegistration.findUnique({ where: { chatId } });
    if (!row) return null;
    try {
      return { step: row.step as At, data: JSON.parse(row.data), messageId: row.messageId };
    } catch {
      await this.discard(chatId);
      return null;
    }
  }

  private async store(chatId: string, s: State) {
    const values = { step: s.step, data: JSON.stringify(s.data), messageId: s.messageId };
    await this.prisma.botRegistration.upsert({ where: { chatId }, create: { chatId, ...values }, update: values });
  }

  async discard(chatId: string) {
    return (await this.prisma.botRegistration.deleteMany({ where: { chatId } })).count > 0;
  }

  private waiting(chatId: string) {
    return this.prisma.application.count({ where: { type: 'REGISTRATION', telegramChatId: chatId, status: { in: ['NEW', 'IN_REVIEW'] } } });
  }

  /** /register, or its button: begins, or goes on where they stopped. */
  async start(input: ChatInput) {
    const { chatId, ctx } = input;
    if (await this.waiting(chatId)) return void (await this.telegram.post(chatId, `⏳ <b>${tr('regWaitingTitle', ctx.lang)}</b>\n\n${tr('regWaiting', ctx.lang)}`, { remove_keyboard: true }));
    const state = (await this.load(chatId)) ?? { step: 'fullName' as At, data: { lang: ctx.lang, calendar: calendarFor(ctx.lang) } as Draft, messageId: null };
    await this.closeButtons(chatId, state);
    await this.show(inLanguage(input, state), state);
  }

  /** A message while registering. False when it is not for this conversation. */
  async message(given: ChatInput): Promise<boolean> {
    const s = await this.load(given.chatId);
    if (!s) return false;
    const input = inLanguage(given, s);
    const { chatId, ctx, text, contact, from } = input;
    if (text === '/cancel' || isButton(text, 'regCancel')) { await this.cancel(input, s); return true; }
    if (text?.startsWith('/')) return false;
    if (isButton(text, 'regBack')) { await this.back(input, s); return true; }

    const again = async (key: 'regBadName' | 'regBadBirth' | 'regBadPhone' | 'regBadArea' | 'phoneOwnOnly' | 'regUseButtons') => { await this.closeButtons(chatId, s); await this.show(input, s, tr(key, ctx.lang)); return true; };
    if (s.step === 'phone' && contact) {
      if (!from || contact.user_id !== from.id) return again('phoneOwnOnly');
      // Already in the register with this number: nothing to approve, connect them now.
      if (await this.telegram.connectByPhone(chatId, contact.phone_number, from)) { await this.discard(chatId); return true; }
      return this.answer(input, s, 'phone', { phone: contact.phone_number.startsWith('+') ? contact.phone_number : `+${contact.phone_number}` });
    }
    if (!text) return again(s.step === 'fullName' ? 'regBadName' : s.step === 'phone' ? 'regBadPhone' : 'regUseButtons');
    if (s.step === 'fullName') { const fullName = cleanName(text); return fullName ? this.answer(input, s, 'fullName', { fullName }) : again('regBadName'); }
    if (s.step === 'phone') { const phone = cleanPhone(text); return phone ? this.answer(input, s, 'phone', { phone }) : again('regBadPhone'); }
    if (s.step === 'area') { const area = text.replace(/\s+/g, ' ').trim(); return area.length >= 2 && area.length <= 120 ? this.answer(input, s, 'area', { area }) : again('regBadArea'); }
    if (s.step === 'birthDate') {
      const birthDate = readBirthDate(text, s.data.calendar ?? 'international');
      if (!birthDate) return again('regBadBirth');
      if (ageOn(birthDate) < MIN_AGE) {
        await this.discard(chatId);
        await this.closeButtons(chatId, s);
        await this.telegram.post(chatId, `💛 ${tr('regTooYoung', ctx.lang, { n: MIN_AGE })}`, { remove_keyboard: true });
        return true;
      }
      return this.answer(input, s, 'birthDate', { birthDate });
    }
    return again('regUseButtons');
  }

  /** A button under one of the questions ("reg:…"). */
  async button(given: ChatInput, action: string, messageId: number): Promise<void> {
    const s = await this.load(given.chatId);
    // A button of an older question, or of a registration that is finished.
    if (!s || s.messageId !== messageId) return void (await this.telegram.editText(given.chatId, messageId, null));
    const input = inLanguage(given, s);
    const [what, value] = action.split(':');
    if (what === 'cancel') return this.cancel(input, s);
    if (what === 'back') return this.back(input, s);
    if (what === 'lang' && s.step === 'fullName' && isLang(value)) { s.data.lang = value; s.data.calendar = calendarFor(value); return this.show(inLanguage(given, s), s, undefined, true); }
    if (what === 'name' && s.step === 'fullName') { const fullName = cleanName(input.name ?? ''); if (fullName) await this.answer(input, s, 'fullName', { fullName }); return; }
    if (what === 'gender' && s.step === 'gender' && (value === 'MALE' || value === 'FEMALE')) return void (await this.answer(input, s, 'gender', { gender: value }));
    if (what === 'cal' && s.step === 'birthDate') { s.data.calendar = value === 'et' ? 'ethiopian' : 'international'; return this.show(input, s, undefined, true); }
    if (what === 'skip' && (s.step === 'birthDate' || s.step === 'area')) return void (await this.answer(input, s, s.step, { [s.step]: null }));
    if (what === 'change' && s.step === 'review') { s.step = 'change'; return this.show(input, s, undefined, true); }
    if (what === 'edit' && s.step === 'change' && STEPS.includes(value as Step)) { await this.closeButtons(input.chatId, s); s.step = value as Step; s.data.editing = true; return this.show(input, s); }
    if (what === 'send' && s.step === 'review') return this.submit(input, s);
  }

  private async answer(input: ChatInput, s: State, step: Step, values: Partial<Draft>): Promise<boolean> {
    Object.assign(s.data, values);
    const { chatId, ctx } = input;
    const done = answered(step, s.data, ctx.lang);
    // The phone question has a keyboard in place of the letters; it goes away with the next message.
    if (step === 'phone') await this.telegram.post(chatId, done, { remove_keyboard: true });
    else if (s.messageId) await this.telegram.editText(chatId, s.messageId, done);
    s.messageId = null;
    s.step = s.data.editing ? 'review' : STEPS[STEPS.indexOf(step) + 1] ?? 'review';
    delete s.data.editing;
    await this.show(input, s);
    return true;
  }

  private async back(input: ChatInput, s: State) {
    await this.closeButtons(input.chatId, s);
    if (s.data.editing || s.step === 'change') { delete s.data.editing; s.step = 'review'; }
    else s.step = s.step === 'review' ? 'area' : STEPS[Math.max(0, STEPS.indexOf(s.step) - 1)];
    await this.show(input, s);
  }

  private async cancel({ chatId, ctx }: ChatInput, s: State) {
    await this.discard(chatId);
    await this.closeButtons(chatId, s);
    await this.telegram.post(chatId, tr('regCancelled', ctx.lang), { remove_keyboard: true });
  }

  /** Buttons that no longer do anything are taken away. */
  private async closeButtons(chatId: string, s: State) {
    if (s.messageId) await this.telegram.editText(chatId, s.messageId, null);
    s.messageId = null;
  }

  private async show(input: ChatInput, s: State, error?: string, replace = false) {
    const { chatId, ctx, name } = input;
    const { lang } = ctx;
    const nav: InlineButton[] = [
      ...(s.step === 'fullName' && !s.data.editing ? [] : [{ text: `‹ ${tr('regBack', lang)}`, callback_data: 'reg:back' }]),
      { text: `✖️ ${tr('regCancel', lang)}`, callback_data: 'reg:cancel' },
    ];
    let html: string;
    let rows: InlineButton[][] = [];
    if (s.step === 'review') {
      html = summary(ctx, s.data);
      rows = [[{ text: `✅ ${tr('regSend', lang)}`, callback_data: 'reg:send' }], [{ text: `✏️ ${tr('regChange', lang)}`, callback_data: 'reg:change' }, { text: `✖️ ${tr('regCancel', lang)}`, callback_data: 'reg:cancel' }]];
    } else if (s.step === 'change') {
      html = `✏️ <b>${tr('regChangeWhat', lang)}</b>`;
      rows = [...STEPS.map((x) => [{ text: labelOf(x, lang), callback_data: `reg:edit:${x}` }]), [{ text: `‹ ${tr('regBack', lang)}`, callback_data: 'reg:back' }]];
    } else {
      html = question(ctx, s.step, s.data, error);
      const tick = (on: boolean, text: string) => (on ? `✓ ${text}` : text);
      const suggestion = s.step === 'fullName' ? cleanName(name ?? '') : null;
      if (suggestion) rows.push([{ text: `👤 ${suggestion}`, callback_data: 'reg:name' }]);
      if (s.step === 'fullName' && !s.data.editing) rows.push(LANGS.map((l) => ({ text: tick(l === lang, l === 'om' ? 'Oromoo' : LANGUAGE_NAMES[l]), callback_data: `reg:lang:${l}` })));
      if (s.step === 'gender') rows.push([{ text: `👨 ${tr('regMale', lang)}`, callback_data: 'reg:gender:MALE' }, { text: `👩 ${tr('regFemale', lang)}`, callback_data: 'reg:gender:FEMALE' }]);
      if (s.step === 'birthDate') rows.push([{ text: tick(s.data.calendar === 'ethiopian', tr('regEthiopian', lang)), callback_data: 'reg:cal:et' }, { text: tick(s.data.calendar !== 'ethiopian', tr('regInternational', lang)), callback_data: 'reg:cal:int' }]);
      if (s.step === 'birthDate' || s.step === 'area') rows.push([{ text: `${tr('regSkip', lang)} ›`, callback_data: 'reg:skip' }]);
      rows.push(nav);
    }
    if (s.step === 'phone') {
      await this.telegram.post(chatId, html, { resize_keyboard: true, keyboard: [[{ text: `📱 ${tr('sharePhone', lang)}`, request_contact: true }], [{ text: `‹ ${tr('regBack', lang)}` }, { text: `✖️ ${tr('regCancel', lang)}` }]] });
    } else if (replace && s.messageId) await this.telegram.editText(chatId, s.messageId, html, rows);
    else s.messageId = await this.telegram.post(chatId, html, { inline_keyboard: rows });
    await this.store(chatId, s);
  }

  private async submit(input: ChatInput, s: State) {
    const { chatId, ctx } = input;
    // Whoever removes the draft sends it, so pressing twice sends it once.
    if (!(await this.discard(chatId)) || (await this.waiting(chatId))) return;
    const { fullName, gender, birthDate, phone, area } = s.data;
    if (!fullName || !gender || !phone) return this.start(input);
    const app = await this.prisma.application.create({
      data: { type: 'REGISTRATION', fullName, phone, telegramChatId: chatId, language: ctx.lang, answersEnc: encrypt(JSON.stringify({ fullName, gender, birthDate: birthDate ?? null, phone, area: area ?? null })) },
    });
    await this.closeButtons(chatId, s);
    await this.telegram.post(chatId, `🎉 <b>${tr('regSentTitle', ctx.lang)}</b>\n\n${tr('regSent', ctx.lang)}`, { remove_keyboard: true });
    await this.notifications.applicationReceived(app, REVIEWERS);
  }
}
