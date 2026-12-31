import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser, can, canManageRequests } from '../auth/permissions';
import { sortByField } from '../common/encrypted-query';
import { optId, optText, optUrl, reqText, str } from '../common/validation';
import { PrismaService } from '../prisma.service';
import * as M from '../telegram/messages';
import { TelegramService } from '../telegram/telegram.service';
import { BibleService } from './bible.service';
import { REACH, recipient, StudyService } from './study.service';
import { notReady, openWeeks, outlineSchema, studentView } from './rules';

const settingsSchema = z.object({
  title: reqText(160),
  description: optText(4000),
  imageUrl: optUrl(),
  release: z.enum(['WEEKLY', 'ANYTIME']).optional(),
  startsOn: z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a full date').nullable()).optional(),
  passPercent: z.coerce.number().int().min(1).max(100).optional(),
  access: z.enum(['INVITED', 'REGISTER', 'EVERYONE']).optional(),
  leaderId: optId(),
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED']).optional(),
});

const issue = (path: string, message: string) => new BadRequestException({ statusCode: 400, message: 'Validation failed', issues: [{ path, message }] });

/** Administrators manage every class; pastors and leaders the ones they lead. */
export const studyScope = (user: AuthUser): Prisma.StudyClassWhereInput => (canManageRequests(user) ? {} : { leaderId: user.id });

const INCLUDE = {
  leader: { select: { id: true, name: true } },
  groups: { select: { group: { select: { id: true, name: true } } } },
  weeks: { orderBy: { position: 'asc' }, include: { items: { orderBy: { position: 'asc' } } } },
} satisfies Prisma.StudyClassInclude;

const passages = (c: { weeks: { items: { passage: string | null }[] }[] }) => c.weeks.flatMap((w) => w.items.map((i) => i.passage));

/** Writing self-paced classes, choosing students and following their progress. Uses the "classes" permission. */
@Controller('manage/study')
@UseGuards(AuthGuard)
export class StudyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly telegram: TelegramService,
    private readonly study: StudyService,
    private readonly bible: BibleService,
  ) {}

  private async find(user: AuthUser, id: string) {
    const c = await this.prisma.studyClass.findFirst({ where: { AND: [{ id }, studyScope(user)] }, include: INCLUDE });
    if (!c) throw new NotFoundException();
    return c;
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'classes', 'read');
    const status = str(query.status);
    const items = await this.prisma.studyClass.findMany({
      where: { AND: [studyScope(user), status && ['DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED'].includes(status) ? { status: status as 'DRAFT' } : { status: { not: 'ARCHIVED' } }] },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, title: true, status: true, release: true, access: true, startsOn: true, imageUrl: true, leader: { select: { id: true, name: true } },
        _count: { select: { weeks: true } }, members: { where: { status: { not: 'DROPPED' } }, select: { status: true } },
      },
    });
    return {
      items: items.map(({ members, _count, ...c }) => ({ ...c, weeks: _count.weeks, students: members.length, completed: members.filter((m) => m.status === 'COMPLETED').length })),
      canCreate: can(user, 'classes', 'create'),
      canManage: canManageRequests(user),
    };
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'classes', 'read');
    const c = await this.find(user, id);
    const members = await this.prisma.studyMember.findMany({
      where: { classId: id },
      include: {
        person: { select: { id: true, fullName: true, phone: true, telegramChatId: true } },
        guest: { select: { name: true, stopped: true } },
        progress: { select: { itemId: true, doneAt: true, bestScore: true, attempts: true } },
      },
    });
    const now = new Date();
    const open = openWeeks(c, now);
    return {
      ...c,
      groups: c.groups.map((g) => g.group),
      openWeeks: open,
      versesToCheck: await this.bible.unchecked(passages(c)),
      members: sortByField(
        members.map(({ person, guest, progress, ...m }) => {
          const v = studentView(c, new Set(progress.filter((p) => p.doneAt).map((p) => p.itemId)), now);
          return { ...m, name: person?.fullName ?? guest?.name ?? '', phone: person?.phone ?? null, telegram: person ? !!person.telegramChatId : !guest?.stopped, percent: v.percent, finished: v.finished, total: v.total, nextId: v.nextId, progress };
        }),
        'name',
        'asc',
      ),
      canManage: canManageRequests(user),
      telegramEnabled: this.telegram.enabled,
      appReady: !!this.telegram.learnUrl,
      shareUrl: this.telegram.classLink(c.id),
    };
  }

  private async assertLeader(id: string | null | undefined) {
    if (!id) return;
    const ok = await this.prisma.user.count({ where: { id, active: true, role: { in: ['PASTOR', 'CONTENT_EDITOR'] } } });
    if (!ok) throw issue('leaderId', 'Choose an active pastor or leader');
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertCan(user, 'classes', 'create');
    const { status: _draft, startsOn, leaderId, ...input } = settingsSchema.parse(body);
    const admin = canManageRequests(user);
    if (admin) await this.assertLeader(leaderId);
    const c = await this.prisma.studyClass.create({ data: { ...input, startsOn: startsOn ? new Date(`${startsOn}T00:00:00Z`) : null, leaderId: admin ? leaderId ?? null : user.id } });
    await this.audit.log(user, 'create', 'StudyClass', c.id, { summary: c.title });
    return this.get(user, c.id);
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.find(user, id);
    const { startsOn, leaderId, ...input } = settingsSchema.partial().parse(body);
    const admin = canManageRequests(user);
    if (admin && leaderId !== c.leaderId) await this.assertLeader(leaderId);
    if (input.status === 'OPEN' && c.status !== 'OPEN') {
      const reason = notReady(c.weeks);
      if (reason) throw new BadRequestException(reason);
    }
    const next = await this.prisma.studyClass.update({
      where: { id },
      data: { ...input, ...(startsOn === undefined ? {} : { startsOn: startsOn ? new Date(`${startsOn}T00:00:00Z`) : null }), ...(admin && leaderId !== undefined ? { leaderId } : {}) },
    });
    await this.audit.log(user, 'update', 'StudyClass', id, { summary: `${next.title}${next.status !== c.status ? ` (${next.status.toLowerCase()})` : ''}` });
    // Students added while it was a draft hear about it when it opens.
    let sent = 0;
    if (c.status === 'DRAFT' && next.status === 'OPEN') sent = await this.study.announce(id);
    return { ...(await this.get(user, id)), sent };
  }

  /** The class's Bible readings in each language, for someone to check before students can open them. */
  @Get(':id/verses')
  async verses(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'classes', 'update');
    return this.bible.review(passages(await this.find(user, id)));
  }

  @Post(':id/verses')
  @HttpCode(200)
  async checkVerses(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.find(user, id);
    const { ids, show } = z.object({ ids: z.array(z.string().max(40)).min(1).max(1000), show: z.boolean() }).parse(body);
    const count = await this.bible.setChecked(passages(c), ids, show ? user.id : null);
    await this.audit.log(user, 'update', 'StudyClass', id, { summary: `${c.title} (${count} Bible texts ${show ? 'approved' : 'hidden'})` });
    return this.bible.review(passages(c));
  }

  /** Saves all weeks, lessons and quizzes at once. Kept ones keep their students' progress. */
  @Put(':id/outline')
  async outline(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.find(user, id);
    const input = outlineSchema.parse(body);
    if (+input.outlineAt !== +c.outlineAt) throw new ConflictException('Someone else changed this class in the meantime. Reload the page to see their version.');
    const weekIds = new Set(c.weeks.map((w) => w.id));
    const itemIds = new Set(c.weeks.flatMap((w) => w.items.map((i) => i.id)));
    const take = (known: Set<string>, given: string | undefined) => (given && known.delete(given) ? { id: given, exists: true } : { id: randomUUID(), exists: false });
    const weekOps: Prisma.PrismaPromise<unknown>[] = [];
    const itemOps: Prisma.PrismaPromise<unknown>[] = [];
    let added = false;
    const saved = input.weeks.map((w, position) => {
      const week = take(weekIds, w.id);
      const data = { position, title: w.title, summary: w.summary ?? null };
      weekOps.push(week.exists ? this.prisma.studyWeek.update({ where: { id: week.id }, data }) : this.prisma.studyWeek.create({ data: { id: week.id, classId: id, ...data } }));
      w.items.forEach((i, at) => {
        const item = take(itemIds, i.id);
        added ||= !item.exists;
        const quiz = i.kind === 'QUIZ';
        const fields = { weekId: week.id, position: at, kind: i.kind, title: i.title, passage: i.passage ?? null, body: i.body ?? null, videoUrl: i.videoUrl ?? null, fileUrl: i.fileUrl ?? null, questions: (quiz ? i.questions : []) as unknown as Prisma.InputJsonValue };
        itemOps.push(item.exists ? this.prisma.studyItem.update({ where: { id: item.id }, data: fields }) : this.prisma.studyItem.create({ data: { id: item.id, ...fields } }));
      });
      return { title: w.title, items: w.items };
    });
    const reason = c.status === 'OPEN' ? notReady(saved) : null;
    if (reason) throw new BadRequestException(reason);
    // Items are moved to their new week before old weeks are deleted, so moving one never loses progress.
    await this.prisma.$transaction([
      ...weekOps,
      ...itemOps,
      this.prisma.studyItem.deleteMany({ where: { id: { in: [...itemIds] } } }),
      this.prisma.studyWeek.deleteMany({ where: { id: { in: [...weekIds] } } }),
      // A class can be written week by week: whoever had finished it has something new to do.
      ...(added ? [this.prisma.studyMember.updateMany({ where: { classId: id, status: 'COMPLETED' }, data: { status: 'ENROLLED', completedAt: null } })] : []),
      this.prisma.studyClass.update({ where: { id }, data: { outlineAt: new Date() } }),
    ]);
    await this.audit.log(user, 'update', 'StudyClass', id, { summary: `${c.title}: lessons` });
    return this.get(user, id);
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'classes', 'delete');
    const c = await this.find(user, id);
    const own = { where: { entity: 'StudyClass', entityId: id } };
    await this.prisma.$transaction([this.prisma.studyClass.delete({ where: { id } }), this.prisma.translation.deleteMany(own), this.prisma.contentLanguage.deleteMany(own)]);
    await this.audit.log(user, 'delete', 'StudyClass', id, { summary: c.title });
    return { ok: true };
  }

  /* -------------------------------------------------------------- students */

  private async findMember(user: AuthUser, id: string, memberId: string) {
    assertCan(user, 'classes', 'update');
    const c = await this.find(user, id);
    const m = await this.prisma.studyMember.findFirst({ where: { id: memberId, classId: id }, include: REACH });
    if (!m) throw new NotFoundException();
    return { c, m };
  }

  @Post(':id/members')
  async addMember(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.find(user, id);
    const { personId } = z.object({ personId: z.string().min(1).max(40) }).parse(body);
    if (!(await this.prisma.person.count({ where: { id: personId } }))) throw new BadRequestException('This person is not in the register. Register them under People first.');
    const m = await this.prisma.studyMember.upsert({
      where: { classId_personId: { classId: id, personId } },
      create: { classId: id, personId },
      update: { status: 'ENROLLED', completedAt: null },
    });
    await this.audit.log(user, 'update', 'StudyClass', id, { summary: `Added a student to ${c.title}` });
    const sent = await this.study.announce(id, [m.id]);
    return { ...(await this.get(user, id)), sent };
  }

  /** Invites a whole group: its people now, and whoever is added to it later. */
  @Post(':id/groups')
  @HttpCode(200)
  async inviteGroup(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.find(user, id);
    if (c.status !== 'DRAFT' && c.status !== 'OPEN') throw new BadRequestException('Open the class again before inviting a group.');
    const { groupId } = z.object({ groupId: z.string().min(1).max(40) }).parse(body);
    const group = await this.prisma.peopleGroup.findUnique({ where: { id: groupId } });
    if (!group) throw new NotFoundException();
    await this.prisma.studyClassGroup.upsert({ where: { classId_groupId: { classId: id, groupId } }, create: { classId: id, groupId }, update: {} });
    const result = await this.study.enrolGroups({ classId: id, groupId });
    await this.audit.log(user, 'update', 'StudyClass', id, { summary: `${c.title}: invited ${group.name} (+${result.added})` });
    return { ...(await this.get(user, id)), ...result };
  }

  /** New people in the group no longer join. Those already in the class stay. */
  @Delete(':id/groups/:groupId')
  async uninviteGroup(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('groupId') groupId: string) {
    assertCan(user, 'classes', 'update');
    await this.find(user, id);
    await this.prisma.studyClassGroup.deleteMany({ where: { classId: id, groupId } });
    return this.get(user, id);
  }

  @Patch(':id/members/:memberId')
  async updateMember(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: unknown) {
    await this.findMember(user, id, memberId);
    const { status } = z.object({ status: z.enum(['ENROLLED', 'COMPLETED', 'DROPPED']) }).parse(body);
    await this.prisma.studyMember.update({ where: { id: memberId }, data: { status, completedAt: status === 'COMPLETED' ? new Date() : null } });
    return this.get(user, id);
  }

  @Post(':id/members/:memberId/telegram-link')
  @HttpCode(200)
  async link(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string) {
    const { m } = await this.findMember(user, id, memberId);
    if (!m.personId) throw new BadRequestException('This student is already on Telegram.');
    return { url: await this.telegram.linkFor('person', m.personId), enabled: this.telegram.enabled };
  }

  /** A friendly nudge to one student, sent by the leader. */
  @Post(':id/members/:memberId/remind')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async remind(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string) {
    const { c, m } = await this.findMember(user, id, memberId);
    if (c.status !== 'OPEN' || m.status !== 'ENROLLED') throw new BadRequestException('Reminders are only for students in an open class.');
    if (!this.telegram.enabled) throw new BadRequestException('The church Telegram bot is not set up yet.');
    const to = recipient(m);
    if (!to) throw new BadRequestException('This person has not connected Telegram yet.');
    const version = await this.study.versions(c);
    const sent = await this.telegram.sendLocalized([to], (ctx) => M.studyNudge(ctx, { className: version(ctx.lang).title }), (lang) => this.telegram.learnButton(lang, id));
    if (!sent) throw new BadRequestException('Telegram did not deliver the message. Try again, or send this person a new Telegram link if they blocked the bot.');
    await this.prisma.studyMember.update({ where: { id: memberId }, data: { remindedAt: new Date() } });
    return this.get(user, id);
  }
}
