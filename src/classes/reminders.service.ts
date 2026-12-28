import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { sessionReminder } from '../telegram/messages';
import { TelegramService } from '../telegram/telegram.service';
import { DEFAULT_WEEKS, sessionTimes } from './sessions';
import { churchDay } from '../common/time';

const EVERY_MS = 10 * 60_000;

/**
 * Background jobs for classes, run every 10 minutes:
 * - Telegram reminder to members about 24 hours before each session;
 * - keep open-ended classes topped up with sessions for the coming weeks.
 */
@Injectable()
export class ClassRemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('ClassReminders');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), EVERY_MS);
    setTimeout(() => void this.tick(), 30_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.remind();
      await this.topUp();
    } catch (e) {
      this.log.warn(`Class jobs failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Sessions starting within the next 24 hours that have not been announced yet. */
  async remind() {
    if (!this.telegram.enabled) return;
    const now = new Date();
    const due = await this.prisma.classSession.findMany({
      where: { status: 'SCHEDULED', remindedAt: null, startsAt: { gt: new Date(now.getTime() + 30 * 60_000), lte: new Date(now.getTime() + 24 * 3600_000) }, class: { status: 'ACTIVE' } },
      include: { class: { select: { id: true, name: true, location: true, course: { select: { ethiopianTime: true } } } } },
      take: 100,
    });
    for (const s of due) {
      await this.prisma.classSession.update({ where: { id: s.id }, data: { remindedAt: now } });
      const members = await this.prisma.classMember.findMany({
        where: { classId: s.classId, status: 'ENROLLED', person: { telegramChatId: { not: null } } },
        select: { person: { select: { telegramChatId: true, language: true } } },
      });
      const where = s.location ?? s.class.location;
      // Each student is reminded in their own language.
      await this.telegram.sendLocalized(
        members.map((m) => ({ chatId: m.person.telegramChatId!, language: m.person.language })),
        (ctx) => sessionReminder({ ...ctx, ethiopian: s.class.course.ethiopianTime }, { className: s.class.name, startsAt: s.startsAt, endsAt: s.endsAt, place: where, topic: s.topic }),
      );
    }
  }

  /** Classes without an end date always have sessions scheduled a few weeks ahead. */
  async topUp() {
    const classes = await this.prisma.churchClass.findMany({ where: { status: 'ACTIVE', endsOn: null }, select: { id: true, schedule: true } });
    const now = new Date();
    const horizon = new Date(now.getTime() + 4 * 7 * 86400_000);
    for (const c of classes) {
      const last = await this.prisma.classSession.findFirst({ where: { classId: c.id }, orderBy: { startsAt: 'desc' }, select: { startsAt: true } });
      if (last && last.startsAt > horizon) continue;
      const from = last ? new Date(last.startsAt.getTime() + 60_000) : now;
      const startsOn = churchDay(from).date;
      const times = sessionTimes((c.schedule as any) ?? [], startsOn, null, from).slice(0, DEFAULT_WEEKS * 7);
      if (times.length) await this.prisma.classSession.createMany({ data: times.map((t) => ({ classId: c.id, startsAt: t.startsAt, endsAt: t.endsAt })) });
    }
  }
}
