import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import * as M from '../telegram/messages';
import { Recipient, TelegramService } from '../telegram/telegram.service';
import { applyTexts, StoredTexts } from '../translations/texts';
import { openWeeks, Question } from './rules';

type Json = Record<string, any>;

/**
 * The translatable texts of a self-paced class, arranged by id so that a translation stays with its lesson or
 * question when it is moved. Works with whatever part of the class was loaded.
 */
export function studyTexts(c: Json): Json {
  const weeks: Json[] = c.weeks ?? [];
  const items = weeks.flatMap((w) => (w.items ?? []) as Json[]);
  const byId = (rows: Json[], fields: string[]) => Object.fromEntries(rows.map((r) => [r.id, Object.fromEntries(fields.map((f) => [f, r[f]]))]));
  return {
    title: c.title,
    description: c.description,
    weeks: byId(weeks, ['title', 'summary']),
    items: byId(items, ['title', 'passage', 'body']),
    questions: Object.fromEntries(items.flatMap((i) => ((i.questions ?? []) as Question[]).map((q) => [`${i.id}_${q.id}`, { text: q.text, options: [...q.options], explanation: q.explanation }]))),
  };
}

/** Writes translated texts into a class, in place. */
export function translateStudy(c: Json, stored: StoredTexts) {
  const t = studyTexts(c);
  applyTexts('StudyClass', t, stored);
  const put = (row: Json, from: Json | undefined) => { for (const [k, v] of Object.entries(from ?? {})) if (k in row) row[k] = v; };
  put(c, { title: t.title, description: t.description });
  for (const w of (c.weeks ?? []) as Json[]) {
    put(w, t.weeks[w.id]);
    for (const i of (w.items ?? []) as Json[]) {
      put(i, t.items[i.id]);
      if (i.questions) i.questions = (i.questions as Question[]).map((q) => ({ ...q, ...t.questions[`${i.id}_${q.id}`] }));
    }
  }
}

/** Where to write to a student, or null when they cannot be reached on Telegram. */
export const REACH = { person: { select: { telegramChatId: true, language: true } }, guest: { select: { telegramId: true, language: true, stopped: true } } } as const;
export function recipient(m: { person: { telegramChatId: string | null; language: string | null } | null; guest: { telegramId: string; language: string | null; stopped: boolean } | null }): Recipient | null {
  if (m.person) return m.person.telegramChatId ? { chatId: m.person.telegramChatId, language: m.person.language } : null;
  return m.guest && !m.guest.stopped ? { chatId: m.guest.telegramId, language: m.guest.language } : null;
}

/** Telegram accepts about 30 messages a second. */
const BATCH = 25;

@Injectable()
export class StudyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
  ) {}

  /** Shows classes in a language, in place. Only checked translations count. */
  async localize(lang: string | undefined, classes: Json[]) {
    if (typeof lang !== 'string' || !lang || !classes.length) return;
    const rows = await this.prisma.translation.findMany({ where: { entity: 'StudyClass', entityId: { in: classes.map((c) => c.id) }, lang, checked: true } });
    for (const r of rows) for (const c of classes) if (c.id === r.entityId && r.fields) translateStudy(c, r as unknown as StoredTexts);
  }

  /** The class as it reads in each language, for messages. */
  async versions<C extends Json>(c: C): Promise<(lang: string) => C> {
    const rows = await this.prisma.translation.findMany({ where: { entity: 'StudyClass', entityId: c.id, checked: true } });
    const byLang = new Map(rows.filter((r) => r.fields).map((r) => { const copy = structuredClone(c); translateStudy(copy, r as unknown as StoredTexts); return [r.lang, copy]; }));
    return (lang) => byLang.get(lang) ?? c;
  }

  /** Tells students (all, or the given ones) that they are in an open class, with the button that opens it. */
  async announce(classId: string, memberIds?: string[]): Promise<number> {
    const c = await this.prisma.studyClass.findUnique({ where: { id: classId }, include: { weeks: { orderBy: { position: 'asc' }, include: { items: { select: { id: true } } } } } });
    if (!c || c.status !== 'OPEN') return 0;
    const members = await this.prisma.studyMember.findMany({ where: { classId, status: 'ENROLLED', ...(memberIds ? { id: { in: memberIds } } : {}) }, select: { id: true, ...REACH } });
    const reached = members.flatMap((m) => { const to = recipient(m); return to ? [{ id: m.id, to }] : []; });
    await this.prisma.studyMember.updateMany({ where: { id: { in: reached.map((m) => m.id) } }, data: { notifiedWeek: openWeeks(c, new Date()), remindedAt: new Date() } });
    const version = await this.versions(c);
    let sent = 0;
    for (let i = 0; i < reached.length; i += BATCH) {
      if (i) await new Promise((r) => setTimeout(r, 1000));
      sent += await this.telegram.sendLocalized(
        reached.slice(i, i + BATCH).map((m) => m.to),
        (ctx) => M.studyAdded(ctx, { className: version(ctx.lang).title, startsOn: c.startsOn }),
        (lang) => this.telegram.learnButton(lang, classId),
      );
    }
    return sent;
  }

  /**
   * Puts everyone from the invited groups into their classes. Someone already in a class, or taken out of it by a
   * leader, is left as they are. Returns how many were added and how many of them were told on Telegram.
   */
  async enrolGroups(where: Prisma.StudyClassGroupWhereInput): Promise<{ added: number; sent: number }> {
    const links = await this.prisma.studyClassGroup.findMany({ where: { AND: [where, { class: { status: { in: ['DRAFT', 'OPEN'] } } }] }, select: { classId: true, groupId: true } });
    const total = { added: 0, sent: 0 };
    for (const classId of new Set(links.map((l) => l.classId))) {
      const people = await this.prisma.person.findMany({
        where: { stage: { not: 'INACTIVE' }, groups: { some: { groupId: { in: links.filter((l) => l.classId === classId).map((l) => l.groupId) } } }, studies: { none: { classId } } },
        select: { id: true },
      });
      if (!people.length) continue;
      const personId = { in: people.map((p) => p.id) };
      total.added += (await this.prisma.studyMember.createMany({ data: people.map((p) => ({ classId, personId: p.id })), skipDuplicates: true })).count;
      const members = await this.prisma.studyMember.findMany({ where: { classId, personId }, select: { id: true } });
      total.sent += await this.announce(classId, members.map((m) => m.id));
    }
    return total;
  }
}
