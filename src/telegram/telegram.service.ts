import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { matchTelegramPhone } from '../common/phone';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { SettingsService } from '../settings/settings.service';
import * as M from './messages';
import { Ctx, Lang, LANGUAGE_BUTTONS, Localization, resolveLanguage } from './messages';

export { escapeHtml } from './messages';

interface TgUser { id: number; first_name?: string; last_name?: string; language_code?: string }
type TgChat = { id: number; type: string; first_name?: string };

export interface TgUpdate {
  update_id: number;
  message?: { message_id?: number; chat: TgChat; from?: TgUser; text?: string; contact?: { phone_number: string; user_id?: number } };
  callback_query?: { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: TgChat } };
}

export type InlineButton = { text: string; url?: string; callback_data?: string; web_app?: { url: string } };

/** Optional buttons under a message: one link button, or a full inline keyboard. */
export interface Markup {
  button?: { text: string; url: string };
  keyboard?: InlineButton[][];
  /** Show a button that shares the person's own phone number (its label), or take that button away again. */
  sharePhone?: string | false;
  /** With `sharePhone`: a second button that starts registering (its label). */
  register?: string;
}

/** What a conversation in the chat is given: who wrote, what, and the language to answer in. */
export interface ChatInput { chatId: string; ctx: Ctx; from?: TgUser; name?: string; text?: string; contact?: { phone_number: string; user_id?: number } }
/** A conversation that takes over the chat while it runs (registration.service.ts). */
export interface ChatHandler {
  start(input: ChatInput): Promise<void>;
  message(input: ChatInput): Promise<boolean>;
  button(input: ChatInput, action: string, messageId: number): Promise<void>;
  discard(chatId: string): Promise<boolean>;
}

/** Someone the bot writes to: a chat and the language they asked for (null = church default). */
export interface Recipient { chatId: string; language?: string | null }

/** Builds a message for one language. Called once per language, not once per recipient. */
export type Build = (ctx: Ctx) => string;

/**
 * Telegram bot delivery. Staff accounts and people in the register connect by opening
 * t.me/<bot>?start=<code>; the bot stores their chat id. Every message is written in the
 * recipient's language (see messages.ts). With no TELEGRAM_BOT_TOKEN set, every send is a no-op,
 * so the rest of the system works the same without Telegram.
 */
@Injectable()
export class TelegramService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Telegram');
  private username = config.telegram.username;
  private polling = false;
  /** Set by RegistrationService when it starts. */
  registration?: ChatHandler;
  private offset = 0;
  private abort?: AbortController;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  get enabled() {
    return !!config.telegram.token;
  }

  /** Address of the lessons Mini App, or null: Telegram only opens https addresses. */
  get learnUrl(): string | null {
    return config.publicSiteUrl.startsWith('https://') ? `${config.publicSiteUrl}/learn` : null;
  }

  /** Button that opens the lessons inside Telegram, at one class when given. */
  learnButton(lang: Lang, classId?: string): Markup | undefined {
    return this.learnUrl ? { keyboard: [[{ text: `📚 ${M.tr('learnOpen', lang)}`, web_app: { url: `${this.learnUrl}${classId ? `/${classId}` : ''}` } }]] } : undefined;
  }

  /** A link to share: it opens the bot, which answers with the class. */
  classLink(classId: string): string | null {
    return this.enabled && this.username ? `https://t.me/${this.username}?start=c_${classId}` : null;
  }

  async onModuleInit() {
    if (!this.enabled) {
      this.log.log('TELEGRAM_BOT_TOKEN not set: Telegram delivery is off');
      return;
    }
    if (process.env.NODE_ENV === 'test') return;
    // Connect in the background, retrying: a network blip at startup must not leave the bot
    // deaf (people pressing Start would never be connected) until the next restart.
    this.polling = true;
    void this.connect();
  }

  private async connect() {
    for (let attempt = 1; this.polling; attempt++) {
      try {
        const me = await this.call<{ username: string }>('getMe', {});
        this.username ||= me.username;
        this.log.log(`Connected as @${this.username}`);
        void this.setCommands();
        break;
      } catch (e) {
        const msg = (e as Error).message;
        // A wrong token will not fix itself; anything else (network) is retried.
        if (/unauthorized|not found/i.test(msg)) {
          this.log.error(`Telegram rejected the bot token (${msg}). Check TELEGRAM_BOT_TOKEN.`);
          this.polling = false;
          return;
        }
        const wait = Math.min(60, 5 * attempt);
        this.log.warn(`Telegram unreachable (${msg || 'network error'}); retrying in ${wait}s`);
        await new Promise((r) => setTimeout(r, wait * 1000));
      }
    }
    if (!this.polling) return;
    // Without a webhook, ask Telegram for updates ourselves (long polling).
    if (!config.telegram.webhookSecret) {
      await this.call('deleteWebhook', {}).catch(() => undefined);
      void this.pollLoop();
    } else {
      this.polling = false;
    }
  }

  onModuleDestroy() {
    this.polling = false;
    this.abort?.abort();
  }

  /**
   * One Bot API call. Uses node:https rather than fetch: on some networks fetch's connection
   * handling times out against api.telegram.org while plain https connects at once.
   */
  private call<T = unknown>(method: string, body: object, signal?: AbortSignal): Promise<T> {
    const payload = Buffer.from(JSON.stringify(body));
    return new Promise<T>((resolve, reject) => {
      const req = httpsRequest(
        {
          host: 'api.telegram.org',
          path: `/bot${config.telegram.token}/${method}`,
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': payload.length },
          timeout: 60_000,
          signal,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            let json: { ok?: boolean; result?: T; description?: string } = {};
            try {
              json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              /* not JSON */
            }
            if (json.ok) resolve(json.result as T);
            else reject(new Error(json.description ?? `HTTP ${res.statusCode}`));
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('Telegram request timed out')));
      req.on('error', reject);
      req.end(payload);
    });
  }

  private async pollLoop() {
    while (this.polling) {
      try {
        this.abort = new AbortController();
        const updates = await this.call<TgUpdate[]>('getUpdates', { offset: this.offset, timeout: 30, allowed_updates: ['message', 'callback_query'] }, this.abort.signal);
        for (const u of updates) {
          this.offset = u.update_id + 1;
          await this.handleUpdate(u).catch((e) => this.log.warn(`Update failed: ${(e as Error).message}`));
        }
      } catch (e) {
        if (!this.polling) return;
        this.log.warn(`Polling error: ${(e as Error).message}`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  /** The command menu in each language. Failures only matter for the menu, so are just logged. */
  private async setCommands() {
    for (const lang of M.LANGS) {
      try {
        await this.call('setMyCommands', { commands: M.commandList(lang), ...(lang === 'en' ? {} : { language_code: lang }) });
      } catch (e) {
        this.log.warn(`setMyCommands (${lang}) failed: ${(e as Error).message}`);
      }
    }
  }

  /* -------------------------------------------------------------------------------- languages */

  /** Church name and language settings, for message headers and choosing languages. */
  async context(): Promise<{ church: string; localization: Localization; offered: Lang[] }> {
    let all: Record<string, any> = {};
    try {
      all = await this.settings.all();
    } catch {
      /* settings unavailable: English, no church name */
    }
    const org = all.organization ?? {};
    const localization: Localization = all.localization ?? {};
    const offered = (localization.languages ?? []).filter(M.isLang);
    return { church: String(org.shortName || org.name || ''), localization, offered: offered.length ? offered : ['en'] };
  }

  private async ctxFor(own: string | null | undefined, fallback?: Lang | null): Promise<Ctx & { offered: Lang[] }> {
    const c = await this.context();
    const lang = resolveLanguage(own ?? (fallback && c.offered.includes(fallback) ? fallback : null), c.localization);
    return { lang, church: c.church, offered: c.offered };
  }

  /** Language buttons for the languages the church offers; the current one is ticked. */
  private languageKeyboard(offered: Lang[], current: Lang): InlineButton[][] {
    return offered.map((l) => [{ text: `${l === current ? '✓ ' : ''}${LANGUAGE_BUTTONS[l]}`, callback_data: `lang:${l}` }]);
  }

  /** The staff account and/or register person this chat is connected to. */
  private async ownerOf(chatId: string) {
    const [user, person] = await Promise.all([
      this.prisma.user.findUnique({ where: { telegramChatId: chatId }, select: { id: true, name: true, language: true } }),
      this.prisma.person.findUnique({ where: { telegramChatId: chatId }, select: { id: true, fullName: true, language: true } }),
    ]);
    return { user, person, name: user?.name ?? person?.fullName ?? null, language: user?.language ?? person?.language ?? null };
  }

  /* ---------------------------------------------------------------------------------- updates */

  /** Handles /start <code> and a shared phone number (connect), /learn, /language, /help, /stop, language buttons, and anything else (help). */
  async handleUpdate(update: TgUpdate) {
    if (update.callback_query) return this.handleCallback(update.callback_query);
    const msg = update.message;
    if (!msg || msg.chat.type !== 'private') return;
    const chatId = String(msg.chat.id);
    if (msg.contact) return (await this.converse(chatId, msg)) ? undefined : this.handleContact(chatId, msg.contact, msg.from);
    if (!msg.text) return void (await this.converse(chatId, msg));
    const [rawCommand, payload] = msg.text.trim().split(/\s+/, 2);
    const command = rawCommand.toLowerCase().replace(/@\w+$/, '');
    const tgLang = M.fromTelegramLanguage(msg.from?.language_code);
    if (!command.startsWith('/') && (await this.converse(chatId, msg))) return;

    if (command === '/start') await this.prisma.studyGuest.updateMany({ where: { telegramId: chatId, stopped: true }, data: { stopped: false } });
    if (command === '/start' && payload && !payload.startsWith('c_')) {
      const user = await this.prisma.user.findUnique({ where: { telegramLinkCode: payload } });
      const person = user ? null : await this.prisma.person.findUnique({ where: { telegramLinkCode: payload } });
      const owner = user ?? person;
      if (!owner) {
        const ctx = await this.ctxFor(null, tgLang);
        return this.send(chatId, M.linkExpired(ctx));
      }
      if (person) await this.adoptGuest(chatId, person.id);
      const c = await this.context();
      // Someone who has not chosen a language yet gets the one their Telegram app uses.
      const language = owner.language ?? (tgLang && c.offered.includes(tgLang) ? tgLang : null);
      if (user) {
        await this.prisma.user.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } });
        await this.prisma.user.update({ where: { id: user.id }, data: { telegramChatId: chatId, telegramLinkCode: null, ...(user.language ? {} : { language }) } });
      } else {
        await this.prisma.person.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } });
        await this.prisma.person.update({ where: { id: person!.id }, data: { telegramChatId: chatId, telegramLinkCode: null, consentContact: true, ...(person!.language ? {} : { language }) } });
      }
      const lang = resolveLanguage(language, c.localization);
      const ctx: Ctx = { lang, church: c.church };
      const many = c.offered.length > 1;
      const name = user ? user.name : person!.fullName;
      const sent = await this.send(chatId, M.welcome(ctx, name, user ? 'user' : 'person', many), many ? { keyboard: this.languageKeyboard(c.offered, lang) } : undefined);
      if (person) await this.offerLessons(person.id, chatId, ctx);
      return sent;
    }

    const owner = await this.ownerOf(chatId);
    const ctx = await this.ctxFor(owner.language, tgLang);

    if (command === '/start' && payload) {
      const c = await this.prisma.studyClass.findFirst({ where: { id: payload.slice(2), status: 'OPEN', access: { in: owner.person ? ['REGISTER', 'EVERYONE'] : ['EVERYONE'] } }, select: { id: true, title: true, startsOn: true } });
      if (c) return this.send(chatId, M.studyInvite(ctx, { className: c.title, startsOn: c.startsOn }), this.learnButton(ctx.lang, c.id));
    }
    if (command === '/cancel' && (await this.converse(chatId, msg))) return;
    const wantsRegister = command === '/register' || M.LANGS.some((l) => msg.text === `📝 ${M.tr('regButton', l)}`);
    if (wantsRegister && this.registration) {
      if (owner.person) return this.send(chatId, `✅ ${M.escapeHtml(M.tr('regAlready', ctx.lang))}`);
      return this.registration.start(this.chatInput(chatId, ctx, msg));
    }
    if (command === '/stop') {
      await this.registration?.discard(chatId);
      const [g, u, p] = await Promise.all([
        this.prisma.studyGuest.updateMany({ where: { telegramId: chatId }, data: { stopped: true } }),
        this.prisma.user.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } }),
        this.prisma.person.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } }),
      ]);
      return this.send(chatId, g.count + u.count + p.count ? M.stopped(ctx) : M.notConnected(ctx));
    }
    if (command === '/learn' && (owner.person || (await this.prisma.studyClass.count({ where: { status: 'OPEN', access: 'EVERYONE' } })))) return this.send(chatId, M.learnMenu(ctx, !!this.learnUrl), this.learnButton(ctx.lang));
    if (command === '/language' || command === '/lang') {
      if (!owner.name) return this.sendHelp(chatId, ctx, null);
      return this.send(chatId, M.languagePrompt(ctx, ctx.offered), ctx.offered.length > 1 ? { keyboard: this.languageKeyboard(ctx.offered, ctx.lang) } : undefined);
    }
    return this.sendHelp(chatId, ctx, owner.name);
  }

  /** Help; someone who is not connected yet also gets the button that shares their phone number. */
  private sendHelp(chatId: string, ctx: Ctx, name: string | null) {
    return this.send(chatId, M.help(ctx, name), name ? undefined : this.introduce(ctx));
  }

  /** The two ways in for someone we don't know: by the number in the register, or by registering. */
  private introduce(ctx: Ctx): Markup {
    return { sharePhone: M.tr('sharePhone', ctx.lang), register: this.registration && M.tr('regButton', ctx.lang) };
  }

  private chatInput(chatId: string, ctx: Ctx, m: { from?: TgUser; text?: string; contact?: ChatInput['contact'] }): ChatInput {
    return { chatId, ctx, from: m.from, name: [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' '), text: m.text?.trim(), contact: m.contact };
  }

  /** Gives a message to the conversation that is running, if any. */
  private async converse(chatId: string, msg: NonNullable<TgUpdate['message']>): Promise<boolean> {
    if (!this.registration) return false;
    const ctx = await this.ctxFor(null, M.fromTelegramLanguage(msg.from?.language_code));
    return this.registration.message(this.chatInput(chatId, ctx, msg));
  }

  /**
   * Someone shared a phone number with the bot's button. Telegram vouches that it is their own account's number
   * (user_id is the sender), so it connects the one person in the register it belongs to.
   */
  private async handleContact(chatId: string, contact: { phone_number: string; user_id?: number }, from?: TgUser) {
    const tgLang = M.fromTelegramLanguage(from?.language_code);
    const before = await this.ownerOf(chatId);
    const ctx = await this.ctxFor(before.language, tgLang);
    if (!from || contact.user_id !== from.id) return this.send(chatId, M.phoneOwnOnly(ctx), this.introduce(ctx));
    if (!(await this.connectByPhone(chatId, contact.phone_number, from))) return this.send(chatId, M.phoneUnknown(ctx), this.introduce(ctx));
  }

  /** Connects this chat to the one person in the register with this (Telegram-verified) number. False when there is none, or more than one. */
  async connectByPhone(chatId: string, phone: string, from: TgUser): Promise<boolean> {
    const tgLang = M.fromTelegramLanguage(from.language_code);
    const people = await this.prisma.person.findMany({
      where: { OR: [{ phone: { not: null } }, { telegramPhone: { not: null } }] },
      select: { id: true, fullName: true, phone: true, telegramPhone: true, language: true },
    });
    const found = matchTelegramPhone(people, phone);
    if (found.length !== 1) return false;
    const [person] = found;
    const { offered } = await this.context();
    const language = person.language ?? (tgLang && offered.includes(tgLang) ? tgLang : null);
    await this.prisma.person.updateMany({ where: { telegramChatId: chatId, id: { not: person.id } }, data: { telegramChatId: null } });
    await this.prisma.person.update({ where: { id: person.id }, data: { telegramChatId: chatId, telegramLinkCode: null, consentContact: true, ...(person.language ? {} : { language }) } });
    await this.adoptGuest(chatId, person.id);
    const own = await this.ctxFor(language, tgLang);
    await this.send(chatId, M.phoneThanks(own), { sharePhone: false });
    const many = own.offered.length > 1;
    await this.send(chatId, M.welcome(own, person.fullName, 'person', many), many ? { keyboard: this.languageKeyboard(own.offered, own.lang) } : undefined);
    await this.offerLessons(person.id, chatId, own);
    return true;
  }

  /** An approved registration: the chat now belongs to this person, who is told. */
  async connectApproved(person: { id: string; fullName: string; language: string | null }, chatId: string, language: string | null) {
    await this.prisma.person.updateMany({ where: { telegramChatId: chatId, id: { not: person.id } }, data: { telegramChatId: null } });
    await this.prisma.person.update({ where: { id: person.id }, data: { telegramChatId: chatId, telegramLinkCode: null, consentContact: true, ...(person.language ? {} : { language }) } });
    await this.adoptGuest(chatId, person.id);
    const ctx = await this.ctxFor(person.language ?? language);
    await this.send(chatId, M.registrationApproved(ctx, person.fullName));
    await this.offerLessons(person.id, chatId, ctx);
  }

  async tellDeclined(chatId: string, language: string | null) {
    await this.send(chatId, M.registrationDeclined(await this.ctxFor(language)));
  }

  /** Someone who took classes as a guest is now known: their classes and progress move to their record. */
  private async adoptGuest(telegramId: string, personId: string) {
    const guest = await this.prisma.studyGuest.findUnique({ where: { telegramId }, include: { members: { include: { progress: true } } } });
    if (!guest) return;
    for (const m of guest.members) {
      const own = await this.prisma.studyMember.findUnique({ where: { classId_personId: { classId: m.classId, personId } }, include: { progress: { select: { itemId: true } } } });
      if (!own) await this.prisma.studyMember.update({ where: { id: m.id }, data: { personId, guestId: null } });
      else {
        const have = new Set(own.progress.map((p) => p.itemId));
        await this.prisma.studyProgress.updateMany({ where: { id: { in: m.progress.filter((p) => !have.has(p.itemId)).map((p) => p.id) } }, data: { memberId: own.id } });
      }
    }
    await this.prisma.studyGuest.delete({ where: { id: guest.id } });
  }

  /** After connecting: the lessons button, for someone already placed in a self-paced class. */
  private async offerLessons(personId: string, chatId: string, ctx: Ctx) {
    const m = await this.prisma.studyMember.findFirst({ where: { personId, status: 'ENROLLED', class: { status: 'OPEN' } }, select: { class: { select: { id: true, title: true, startsOn: true } } }, orderBy: { joinedAt: 'desc' } });
    if (m) await this.send(chatId, M.studyAdded(ctx, { className: m.class.title, startsOn: m.class.startsOn }), this.learnButton(ctx.lang, m.class.id));
  }

  /** A language button was pressed: save the choice for whoever owns the chat, and confirm. */
  private async handleCallback(q: NonNullable<TgUpdate['callback_query']>) {
    const chat = q.message?.chat;
    if (chat?.type === 'private' && q.data?.startsWith('reg:') && this.registration) {
      await this.call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined);
      const ctx = await this.ctxFor(null, M.fromTelegramLanguage(q.from.language_code));
      return this.registration.button(this.chatInput(String(chat.id), ctx, { from: q.from }), q.data.slice(4), q.message!.message_id);
    }
    const choice = q.data?.startsWith('lang:') ? q.data.slice(5) : null;
    if (!chat || chat.type !== 'private' || !M.isLang(choice)) {
      await this.call('answerCallbackQuery', { callback_query_id: q.id }).catch(() => undefined);
      return;
    }
    const chatId = String(chat.id);
    const c = await this.context();
    const lang = resolveLanguage(choice, c.localization);
    const ctx: Ctx = { lang, church: c.church };
    const [u, p] = await Promise.all([
      this.prisma.user.updateMany({ where: { telegramChatId: chatId }, data: { language: lang } }),
      this.prisma.person.updateMany({ where: { telegramChatId: chatId }, data: { language: lang } }),
    ]);
    if (u.count + p.count === 0) {
      await this.call('answerCallbackQuery', { callback_query_id: q.id, text: M.tr('connectFirst', lang), show_alert: true }).catch(() => undefined);
      return;
    }
    await this.call('answerCallbackQuery', { callback_query_id: q.id, text: `✓ ${M.LANGUAGE_NAMES[lang]}` }).catch(() => undefined);
    try {
      await this.call('editMessageText', {
        chat_id: chatId,
        message_id: q.message!.message_id,
        text: M.languageSaved(ctx),
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: this.languageKeyboard(c.offered, lang) },
      });
    } catch (e) {
      // "message is not modified" when the same language is pressed twice is fine.
      if (!/not modified/i.test((e as Error).message)) this.log.warn(`Could not confirm language: ${(e as Error).message}`);
    }
  }

  /** A one-time link that connects a staff account or a person to this bot. */
  async linkFor(kind: 'user' | 'person', id: string): Promise<string | null> {
    if (!this.enabled || !this.username) return null;
    const code = (kind === 'user' ? 'u' : 'p') + randomBytes(12).toString('base64url');
    if (kind === 'user') await this.prisma.user.update({ where: { id }, data: { telegramLinkCode: code } });
    else await this.prisma.person.update({ where: { id }, data: { telegramLinkCode: code } });
    return `https://t.me/${this.username}?start=${code}`;
  }

  /* ---------------------------------------------------------------------------------- sending */

  /** Sends a message (HTML). Never throws: delivery problems are logged. */
  async send(chatId: string, html: string, markup?: Markup) {
    if (!this.enabled) return false;
    try {
      // Telegram only accepts public http(s) URLs for buttons.
      const url = markup?.button && /^https:\/\//.test(markup.button.url) ? markup.button.url : null;
      const keyboard = markup?.keyboard ?? (url ? [[{ text: markup!.button!.text, url }]] : null);
      await this.call('sendMessage', {
        chat_id: chatId,
        text: html,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}),
        ...(markup?.sharePhone ? { reply_markup: { keyboard: [[{ text: `📱 ${markup.sharePhone}`, request_contact: true }], ...(markup.register ? [[{ text: `📝 ${markup.register}` }]] : [])], resize_keyboard: true, one_time_keyboard: true } } : {}),
        ...(markup?.sharePhone === false ? { reply_markup: { remove_keyboard: true } } : {}),
      });
      return true;
    } catch (e) {
      const msg = (e as Error).message;
      // The person blocked the bot: forget the chat so we stop trying.
      if (/blocked|deactivated|chat not found/i.test(msg)) {
        await this.prisma.user.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } });
        await this.prisma.person.updateMany({ where: { telegramChatId: chatId }, data: { telegramChatId: null } });
        await this.prisma.studyGuest.updateMany({ where: { telegramId: chatId }, data: { stopped: true } });
      }
      this.log.warn(`Send failed: ${msg}`);
      return false;
    }
  }

  /** Sends a message with any keyboard and returns its id, for conversations that edit it later. */
  async post(chatId: string, html: string, replyMarkup?: object): Promise<number | null> {
    if (!this.enabled) return null;
    try {
      const sent = await this.call<{ message_id?: number }>('sendMessage', { chat_id: chatId, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(replyMarkup ? { reply_markup: replyMarkup } : {}) });
      return sent.message_id ?? null;
    } catch (e) {
      this.log.warn(`Send failed: ${(e as Error).message}`);
      return null;
    }
  }

  /** Rewrites a message the bot sent. With no text only its buttons are taken away. */
  async editText(chatId: string, messageId: number, html: string | null, buttons: InlineButton[][] = []) {
    if (!this.enabled) return;
    const reply_markup = { inline_keyboard: buttons };
    await (html === null
      ? this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup })
      : this.call('editMessageText', { chat_id: chatId, message_id: messageId, text: html, parse_mode: 'HTML', reply_markup })
    ).catch(() => undefined); // already so, or too old to change
  }

  /**
   * Sends each recipient the message in their own language. The message is built once per
   * language. Returns how many were delivered.
   */
  async sendLocalized(recipients: Recipient[], build: Build, markup?: (lang: Lang) => Markup | undefined): Promise<number> {
    if (!this.enabled || recipients.length === 0) return 0;
    const c = await this.context();
    const byLang = new Map<Lang, string[]>();
    for (const r of recipients) {
      const lang = resolveLanguage(r.language, c.localization);
      byLang.set(lang, [...(byLang.get(lang) ?? []), r.chatId]);
    }
    let sent = 0;
    await Promise.all(
      [...byLang].map(async ([lang, chats]) => {
        const html = build({ lang, church: c.church });
        const extra = markup?.(lang);
        const results = await Promise.all(chats.map((chat) => this.send(chat, html, extra)));
        sent += results.filter(Boolean).length;
      }),
    );
    return sent;
  }

  /** Sends one message to each staff user who has connected Telegram, in their language, with an "Open" button. */
  async sendToUsers(userIds: string[], build: Build, link?: string | null) {
    if (!this.enabled || userIds.length === 0) return 0;
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds }, telegramChatId: { not: null }, active: true },
      select: { telegramChatId: true, language: true },
    });
    const url = link ? `${config.publicSiteUrl}${link}` : undefined;
    return this.sendLocalized(
      users.map((u) => ({ chatId: u.telegramChatId!, language: u.language })),
      build,
      url ? (lang) => ({ button: { text: M.tr('open', lang), url } }) : undefined,
    );
  }
}
