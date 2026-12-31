import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser } from '../auth/permissions';
import { lookupHash } from '../common/field-encryption';
import { addDays, churchDay, churchDateTime } from '../common/time';
import { PrismaService } from '../prisma.service';

/** Main pages of the website, and "app" for the Telegram app as a whole. */
export const PAGES = ['home', 'about', 'leadership', 'ministries', 'sermons', 'events', 'news', 'giving', 'contact', 'prayer', 'join', 'privacy', 'app'] as const;
const CONTENT = ['Sermon', 'NewsPost', 'Event', 'Ministry', 'Campaign'] as const;
type Content = (typeof CONTENT)[number];

export const seenSchema = z.object({
  entity: z.enum(['Page', ...CONTENT]),
  id: z.string().regex(/^[\w-]{1,40}$/),
  /** A random number kept in the visitor's browser. It says nothing about who they are. */
  visitor: z.string().regex(/^[\w-]{16,40}$/),
  kind: z.enum(['view', 'play', 'read']),
  app: z.boolean().default(false),
  lang: z.enum(['en', 'am', 'om']).optional(),
});

/** Search engines and link previews are not people. */
export const isRobot = (agent: string | undefined) => !agent || /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|curl|wget|python/i.test(agent);

/** Counts a visit from the website or the app. Keeps no name, address or device details. */
@Controller('public/seen')
export class SeenController {
  /** Content known to exist, so each visit does not ask the database again. */
  private readonly known = new Map<string, number>();
  constructor(private readonly prisma: PrismaService) {}

  private async exists(entity: Content | 'Page', id: string): Promise<boolean> {
    if (entity === 'Page') return (PAGES as readonly string[]).includes(id);
    const key = `${entity}:${id}`;
    if ((this.known.get(key) ?? 0) > Date.now()) return true;
    const model = (this.prisma as any)[entity[0].toLowerCase() + entity.slice(1)];
    if (!(await model.count({ where: { id } }))) return false;
    if (this.known.size > 2000) this.known.clear();
    this.known.set(key, Date.now() + 3600_000);
    return true;
  }

  @Post()
  @HttpCode(200)
  // Many people share one address (church Wi-Fi, mobile networks).
  @Throttle({ default: { limit: 900, ttl: 60_000 } })
  async seen(@Req() req: Request, @Body() body: unknown) {
    const v = seenSchema.parse(body);
    if (isRobot(req.headers['user-agent']) || !(await this.exists(v.entity, v.id))) return { ok: true };
    const visitor = lookupHash('ContentVisit', v.visitor).slice(0, 32);
    const day = churchDay(new Date()).date;
    const [played, read] = [v.kind === 'play', v.kind === 'read'];
    // One row per visitor, content and day. Opening it again counts as a new view only after half an hour.
    await this.prisma.$executeRaw`
      INSERT INTO "ContentVisit" ("entity", "entityId", "visitor", "day", "app", "lang", "views", "played", "read", "lastAt")
      VALUES (${v.entity}, ${v.id}, ${visitor}, ${day}::date, ${v.app}, ${v.lang ?? null}, 1, ${played}, ${read}, now())
      ON CONFLICT ("entity", "entityId", "visitor", "day") DO UPDATE SET
        "views" = "ContentVisit"."views" + CASE WHEN "ContentVisit"."lastAt" < now() - interval '30 minutes' THEN 1 ELSE 0 END,
        "played" = "ContentVisit"."played" OR EXCLUDED."played",
        "read" = "ContentVisit"."read" OR EXCLUDED."read",
        "lang" = COALESCE(EXCLUDED."lang", "ContentVisit"."lang"),
        "lastAt" = now()`;
    return { ok: true };
  }
}

interface Totals { people: number; views: number; plays: number; reads: number; app: number }

/** What the visits add up to, for staff. */
@Controller('manage/reach')
@UseGuards(AuthGuard)
export class ReachController {
  constructor(private readonly prisma: PrismaService) {}

  private async totals(from: string, to: string): Promise<Totals> {
    const [row] = await this.prisma.$queryRaw<Totals[]>`
      SELECT count(DISTINCT "visitor")::int AS people,
        coalesce(sum("views") FILTER (WHERE "entity" <> 'Page'), 0)::int AS views,
        (count(*) FILTER (WHERE "played" AND "entity" <> 'Page'))::int AS plays,
        (count(*) FILTER (WHERE "read" AND "entity" <> 'Page'))::int AS reads,
        (count(DISTINCT "visitor") FILTER (WHERE "app"))::int AS app
      FROM "ContentVisit" WHERE "day" >= ${from}::date AND "day" <= ${to}::date`;
    return row;
  }

  @Get()
  async overview(@CurrentUser() user: AuthUser, @Query('days') daysParam?: string) {
    assertCan(user, 'dashboard', 'read');
    const days = [7, 30, 90].includes(Number(daysParam)) ? Number(daysParam) : 30;
    const today = churchDay(new Date()).date;
    const from = addDays(today, 1 - days);
    const since = churchDateTime(from, '00:00');
    const [now, before, perDay, top, langs, lessons, students, first] = await Promise.all([
      this.totals(from, today),
      this.totals(addDays(from, -days), addDays(from, -1)),
      this.prisma.$queryRaw<{ day: string; people: number }[]>`
        SELECT to_char("day", 'YYYY-MM-DD') AS day, count(DISTINCT "visitor")::int AS people
        FROM "ContentVisit" WHERE "day" >= ${from}::date GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<({ entity: string; id: string } & Totals)[]>`
        SELECT "entity", "entityId" AS id, count(DISTINCT "visitor")::int AS people, sum("views")::int AS views,
          (count(DISTINCT "visitor") FILTER (WHERE "played"))::int AS plays, (count(DISTINCT "visitor") FILTER (WHERE "read"))::int AS reads,
          (count(DISTINCT "visitor") FILTER (WHERE "app"))::int AS app
        FROM "ContentVisit" WHERE "day" >= ${from}::date GROUP BY 1, 2 ORDER BY people DESC, views DESC LIMIT 300`,
      this.prisma.$queryRaw<{ lang: string; people: number }[]>`
        SELECT "lang", count(DISTINCT "visitor")::int AS people FROM "ContentVisit"
        WHERE "day" >= ${from}::date AND "lang" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`,
      this.prisma.studyProgress.count({ where: { doneAt: { gte: since } } }),
      this.prisma.studyMember.count({ where: { lastActiveAt: { gte: since } } }),
      this.prisma.contentVisit.findFirst({ orderBy: { day: 'asc' }, select: { day: true } }),
    ]);
    // Titles as first written. Content deleted since is left out.
    const ids = (entity: Content) => top.filter((r) => r.entity === entity).map((r) => r.id);
    const title = { id: true, title: true } as const;
    const [sermons, news, events, ministries, campaigns] = await Promise.all([
      this.prisma.sermon.findMany({ where: { id: { in: ids('Sermon') } }, select: title }),
      this.prisma.newsPost.findMany({ where: { id: { in: ids('NewsPost') } }, select: title }),
      this.prisma.event.findMany({ where: { id: { in: ids('Event') } }, select: title }),
      this.prisma.ministry.findMany({ where: { id: { in: ids('Ministry') } }, select: { id: true, name: true } }),
      this.prisma.campaign.findMany({ where: { id: { in: ids('Campaign') } }, select: title }),
    ]);
    const titles = new Map([...sermons, ...news, ...events, ...campaigns, ...ministries.map((m) => ({ id: m.id, title: m.name }))].map((r) => [r.id, r.title]));
    const byDay = new Map(perDay.map((d) => [d.day, d.people]));
    return {
      days, since: first ? first.day.toISOString().slice(0, 10) : null,
      now, before, langs,
      perDay: Array.from({ length: days }, (_, i) => { const day = addDays(from, i); return { day, people: byDay.get(day) ?? 0 }; }),
      content: top.filter((r) => titles.has(r.id)).map((r) => ({ ...r, title: titles.get(r.id)! })),
      pages: top.filter((r) => r.entity === 'Page'),
      lessons: { done: lessons, students },
    };
  }

  /** All-time people and views for each item of one kind, for its list. */
  @Get('totals')
  async all(@CurrentUser() user: AuthUser, @Query('entity') entity?: string) {
    assertCan(user, 'dashboard', 'read');
    const kind = z.enum(CONTENT).parse(entity);
    const rows = await this.prisma.$queryRaw<{ id: string; people: number; views: number }[]>(Prisma.sql`
      SELECT "entityId" AS id, count(DISTINCT "visitor")::int AS people, sum("views")::int AS views FROM "ContentVisit" WHERE "entity" = ${kind} GROUP BY 1`);
    return Object.fromEntries(rows.map(({ id, ...r }) => [id, r]));
  }
}
