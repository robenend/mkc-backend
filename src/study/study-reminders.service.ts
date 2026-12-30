import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CHURCH_TIME_ZONE } from '../common/time';
import { PrismaService } from '../prisma.service';
import { studyNudge, studyWeek } from '../telegram/messages';
import { TelegramService } from '../telegram/telegram.service';
import { REACH, recipient, StudyService } from './study.service';
import { openWeeks, studentView } from './rules';

const DAY = 86400_000;
/** Quiet days before a gentle reminder, and how long someone may be silent before the bot stops asking. */
const NUDGE_AFTER = 5 * DAY;
const GIVE_UP_AFTER = 28 * DAY;

/** Messages are only sent between 8 in the morning and 8 in the evening, church time. */
export function isDaytime(now: Date): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: CHURCH_TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(now));
  return hour >= 8 && hour < 20;
}

/** What to send a student now: news of a week that has opened, a reminder after some quiet days, or nothing. */
export function dueMessage(
  m: { joinedAt: Date; lastActiveAt: Date | null; remindedAt: Date | null; notifiedWeek: number },
  open: number,
  hasWork: boolean,
  release: string,
  now: Date,
): 'week' | 'nudge' | null {
  if (!hasWork) return null;
  if (release === 'WEEKLY' && open > m.notifiedWeek) return 'week';
  const active = +(m.lastActiveAt ?? m.joinedAt);
  if (+now - active > GIVE_UP_AFTER) return null;
  return +now - Math.max(active, +(m.remindedAt ?? 0)) > NUDGE_AFTER ? 'nudge' : null;
}

@Injectable()
export class StudyRemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('StudyReminders');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
    private readonly study: StudyService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    const run = () => void this.tick().catch((e) => this.log.warn(`Study reminders failed: ${(e as Error).message}`));
    this.timer = setInterval(run, 10 * 60_000);
    setTimeout(run, 45_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now = new Date()) {
    if (this.running || !this.telegram.enabled || !isDaytime(now)) return;
    this.running = true;
    try {
      const classes = await this.prisma.studyClass.findMany({
        where: { status: 'OPEN' },
        include: {
          weeks: { orderBy: { position: 'asc' }, select: { id: true, title: true, items: { orderBy: { position: 'asc' }, select: { id: true } } } },
          members: {
            where: { status: 'ENROLLED' },
            include: { ...REACH, progress: { where: { doneAt: { not: null } }, select: { itemId: true } } },
          },
        },
      });
      for (const c of classes) {
        const open = openWeeks(c, now);
        const { members, ...content } = c;
        const version = await this.study.versions(content);
        for (const m of members) {
          const to = recipient(m);
          if (!to) continue;
          const kind = dueMessage(m, open, !!studentView(c, new Set(m.progress.map((p) => p.itemId)), now).nextId, c.release, now);
          if (!kind) continue;
          // Marked first and only if nobody else just did, so a restart or a second server never sends it twice.
          const claimed = await this.prisma.studyMember.updateMany({ where: { id: m.id, notifiedWeek: m.notifiedWeek, remindedAt: m.remindedAt }, data: { remindedAt: now, notifiedWeek: Math.max(open, m.notifiedWeek) } });
          if (!claimed.count) continue;
          await this.telegram.sendLocalized(
            [to],
            (ctx) => (kind === 'week' ? studyWeek(ctx, { className: version(ctx.lang).title, n: open, title: version(ctx.lang).weeks[open - 1].title }) : studyNudge(ctx, { className: version(ctx.lang).title })),
            (lang) => this.telegram.learnButton(lang, c.id),
          );
        }
      }
    } finally {
      this.running = false;
    }
  }
}
