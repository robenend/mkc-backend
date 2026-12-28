import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser, can, canManageRequests, classScopeWhere } from '../auth/permissions';
import { churchDay, formatChurchTime } from '../common/time';
import { optId, optText, pageParams, str } from '../common/validation';
import { NotificationService } from '../notifications/notifications.service';
import { sortByField } from '../common/encrypted-query';
import { PrismaService } from '../prisma.service';
import * as M from '../telegram/messages';
import { Build, TelegramService } from '../telegram/telegram.service';
import { scheduleSchema, sessionTimes } from './sessions';

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a full date');

const classSchema = z.object({
  courseId: z.string().min(1, 'Choose a course').max(40),
  name: z.string().trim().min(2, 'Give the class a name').max(160),
  teacherId: optId(),
  assistantId: optId(),
  location: optText(200),
  schedule: scheduleSchema,
  startsOn: dateOnly,
  endsOn: z.preprocess((v) => (v === '' ? null : v), dateOnly.nullable()).optional(),
  status: z.enum(['PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED']).optional(),
  notes: optText(4000),
});

/** Students are chosen from the people register; new people are registered there first. */
const memberSchema = z.object({ personId: z.string().min(1).max(40) });

const sessionSchema = z.object({
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date().nullable().optional(),
  topic: optText(200),
  location: optText(200),
});

const sessionChangeSchema = z.object({
  action: z.enum(['cancel', 'reschedule', 'restore', 'room', 'update']),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date().nullable().optional(),
  topic: optText(200),
  location: optText(200),
  note: optText(500),
  /** Tell class members on Telegram (default yes for cancel and reschedule). */
  notify: z.boolean().optional(),
});

const attendanceSchema = z.object({
  records: z.array(z.object({ personId: z.string().min(1).max(40), status: z.enum(['PRESENT', 'ABSENT', 'EXCUSED']) })).max(500),
});

/** Classes are taught by pastors and ministry leaders; administrators oversee them and do not teach. */
const TEACHER_ROLES = ['PASTOR', 'CONTENT_EDITOR'] as const;

interface Delivery {
  enabled: boolean;
  enrolled: number;
  connected: number;
  sent: number;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
type Slot = { day: number; start: string; end?: string | null; location?: string | null };
const scheduleText = (slots: Slot[]) =>
  slots.map((x) => `${WEEKDAYS[x.day]} ${x.start}${x.end ? `–${x.end}` : ''}${x.location ? ` (${x.location})` : ''}`).join(', ');

const CLASS_INCLUDE = {
  course: { select: { id: true, name: true, sessionCount: true, passCount: true, ethiopianTime: true } },
  teacher: { select: { id: true, name: true } },
  assistant: { select: { id: true, name: true } },
} as const;

const dateKey = (d: Date) => churchDay(d).date;

@Controller('manage/classes')
@UseGuards(AuthGuard)
export class ClassesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
    private readonly telegram: TelegramService,
  ) {}

  /** Loads a class the user may see, or 404. */
  private async findClass(user: AuthUser, id: string) {
    const c = await this.prisma.churchClass.findFirst({ where: { AND: [{ id }, classScopeWhere(user)] }, include: CLASS_INCLUDE });
    if (!c) throw new NotFoundException();
    return c;
  }

  private async findSession(user: AuthUser, sessionId: string) {
    const s = await this.prisma.classSession.findFirst({ where: { id: sessionId, class: classScopeWhere(user) }, include: { class: { include: CLASS_INCLUDE } } });
    if (!s) throw new NotFoundException();
    return s;
  }

  /** Creates the sessions a schedule implies from `from` onwards, skipping times that already exist. */
  private async generate(classId: string, schedule: z.infer<typeof scheduleSchema>, startsOn: string, endsOn: string | null, from: Date) {
    const times = sessionTimes(schedule, startsOn, endsOn, from);
    if (times.length === 0) return 0;
    const existing = await this.prisma.classSession.findMany({ where: { classId, startsAt: { gte: from } }, select: { startsAt: true, originalStartsAt: true } });
    const taken = new Set(existing.flatMap((s) => [+s.startsAt, s.originalStartsAt ? +s.originalStartsAt : 0]));
    const data = times.filter((t) => !taken.has(+t.startsAt)).map((t) => ({ classId, startsAt: t.startsAt, endsAt: t.endsAt, location: t.location }));
    if (data.length) await this.prisma.classSession.createMany({ data });
    return data.length;
  }

  /**
   * Telegram message to every enrolled member who has connected the bot. Returns who could be
   * reached, so the page can say plainly when nobody was told (no students, or none connected).
   */
  private async tellMembers(classId: string, ethiopian: boolean, build: Build): Promise<Delivery> {
    const members = await this.prisma.classMember.findMany({
      where: { classId, status: 'ENROLLED' },
      select: { person: { select: { telegramChatId: true, language: true } } },
    });
    // Each student gets the message in their own language.
    const recipients = members.filter((m) => !!m.person.telegramChatId).map((m) => ({ chatId: m.person.telegramChatId!, language: m.person.language }));
    const delivery: Delivery = { enabled: this.telegram.enabled, enrolled: members.length, connected: recipients.length, sent: 0 };
    if (!this.telegram.enabled) return delivery;
    delivery.sent = await this.telegram.sendLocalized(recipients, (ctx) => build({ ...ctx, ethiopian }));
    return delivery;
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'classes', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 50, 200);
    const and: Prisma.ChurchClassWhereInput[] = [classScopeWhere(user) as Prisma.ChurchClassWhereInput];
    const admin = canManageRequests(user);
    if (query.mine === 'true' && !admin) and.push({ OR: [{ teacherId: user.id }, { assistantId: user.id }] });
    const teacherFilter = admin ? str(query.teacherId) : undefined;
    if (teacherFilter) and.push({ OR: [{ teacherId: teacherFilter }, { assistantId: teacherFilter }] });
    const status = str(query.status);
    if (status === 'CURRENT') and.push({ status: { in: ['PLANNED', 'ACTIVE'] } });
    else if (status && ['PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED'].includes(status)) and.push({ status: status as any });
    const courseId = str(query.courseId);
    if (courseId) and.push({ courseId });
    const q = str(query.q);
    if (q) and.push({ OR: [{ name: { contains: q, mode: 'insensitive' } }, { course: { name: { contains: q, mode: 'insensitive' } } }] });
    const where = { AND: and };
    const now = new Date();
    const [items, total] = await Promise.all([
      this.prisma.churchClass.findMany({
        where,
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        skip,
        take,
        include: {
          ...CLASS_INCLUDE,
          _count: { select: { members: { where: { status: { not: 'DROPPED' } } } } },
          sessions: { where: { startsAt: { gte: now }, status: { not: 'CANCELLED' } }, orderBy: { startsAt: 'asc' }, take: 1, select: { id: true, startsAt: true, originalStartsAt: true, location: true } },
        },
      }),
      this.prisma.churchClass.count({ where }),
    ]);
    // Everything the user teaches this week, for the "My week" strip.
    const weekEnd = new Date(now.getTime() + 7 * 86400_000);
    const week = await this.prisma.classSession.findMany({
      where: { startsAt: { gte: new Date(now.getTime() - 3 * 3600_000), lt: weekEnd }, class: admin
        // Administrators see the whole church's week (for running classes).
        ? { status: 'ACTIVE', ...(teacherFilter ? { OR: [{ teacherId: teacherFilter }, { assistantId: teacherFilter }] } : {}) }
        : { AND: [classScopeWhere(user) as object, { OR: [{ teacherId: user.id }, { assistantId: user.id }] }] } },
      orderBy: { startsAt: 'asc' },
      take: 60,
      include: { class: { select: { id: true, name: true, location: true, teacher: { select: { id: true, name: true } }, course: { select: { ethiopianTime: true } } } } },
    });
    return { items, total, page, pageSize, week, canManage: admin, canCreate: can(user, 'classes', 'create') };
  }

  @Get('teachers')
  async teachers(@CurrentUser() user: AuthUser) {
    assertCan(user, 'classes', 'create');
    const users = await this.prisma.user.findMany({
      where: { active: true, role: { in: [...TEACHER_ROLES] } },
      select: { id: true, name: true, role: true },
    });
    return sortByField(users, 'name', 'asc');
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'classes', 'read');
    const c = await this.findClass(user, id);
    const [members, sessions, attendance] = await Promise.all([
      this.prisma.classMember.findMany({
        where: { classId: id },
        include: { person: { select: { id: true, fullName: true, phone: true, email: true, stage: true, telegramChatId: true } } },
      }),
      this.prisma.classSession.findMany({ where: { classId: id }, orderBy: { startsAt: 'asc' }, include: { _count: { select: { attendance: { where: { status: 'PRESENT' } } } } } }),
      this.prisma.sessionAttendance.findMany({ where: { session: { classId: id } }, select: { sessionId: true, personId: true, status: true } }),
    ]);
    const held = new Set(sessions.filter((s) => s.status === 'HELD').map((s) => s.id));
    const present = new Map<string, number>();
    for (const a of attendance) if (a.status === 'PRESENT' && held.has(a.sessionId)) present.set(a.personId, (present.get(a.personId) ?? 0) + 1);
    return {
      ...c,
      members: sortByField(members.map((m) => ({ ...m, fullName: m.person.fullName })), 'fullName', 'asc').map(({ fullName: _name, person: { telegramChatId, ...person }, ...m }) => ({
        ...m,
        person: { ...person, telegram: !!telegramChatId },
        attended: present.get(m.personId) ?? 0,
      })),
      sessions,
      attendance,
      heldCount: held.size,
      canManage: canManageRequests(user),
      telegramEnabled: this.telegram.enabled,
    };
  }

  /** Teacher and assistant must be active pastors or leaders, never administrators. */
  private async assertTeachers(ids: (string | null | undefined)[]) {
    const wanted = [...new Set(ids.filter((v): v is string => !!v))];
    if (!wanted.length) return;
    const found = await this.prisma.user.count({ where: { id: { in: wanted }, active: true, role: { in: [...TEACHER_ROLES] } } });
    if (found !== wanted.length) {
      throw new BadRequestException({ statusCode: 400, message: 'Validation failed', issues: [{ path: 'teacherId', message: 'Choose an active pastor or leader. Administrators do not teach classes.' }] });
    }
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertCan(user, 'classes', 'create');
    const input = classSchema.parse(body);
    const admin = canManageRequests(user);
    // Pastors create classes they teach; administrators assign a teacher (they do not teach themselves).
    if (admin && !input.teacherId) {
      throw new BadRequestException({ statusCode: 400, message: 'Validation failed', issues: [{ path: 'teacherId', message: 'Choose who will teach this class' }] });
    }
    const teacherId = admin ? input.teacherId! : user.id;
    if (input.assistantId && input.assistantId === teacherId) throw new BadRequestException('The assistant must be someone other than the teacher');
    await this.assertTeachers(admin ? [teacherId, input.assistantId] : [input.assistantId]);
    if (input.endsOn && input.endsOn < input.startsOn) throw new BadRequestException('The end date is before the start date');
    const course = await this.prisma.course.findUnique({ where: { id: input.courseId } });
    if (!course) throw new BadRequestException('Unknown course');
    const created = await this.prisma.churchClass.create({
      data: {
        courseId: input.courseId,
        name: input.name,
        teacherId,
        assistantId: input.assistantId || null,
        location: input.location ?? null,
        schedule: input.schedule,
        startsOn: new Date(`${input.startsOn}T00:00:00Z`),
        endsOn: input.endsOn ? new Date(`${input.endsOn}T00:00:00Z`) : null,
        status: input.status ?? 'ACTIVE',
        notes: input.notes ?? null,
      },
    });
    const count = await this.generate(created.id, input.schedule, input.startsOn, input.endsOn ?? null, new Date(0));
    await this.audit.log(user, 'create', 'ChurchClass', created.id, { summary: `${created.name} (${count} sessions)` });
    if (teacherId !== user.id) {
      await this.notifications.classChanged(user, [teacherId], created, { kind: 'teacher', sessions: count });
    }
    return this.get(user, created.id);
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const existing = await this.findClass(user, id);
    const input = classSchema.partial().extend({ regenerate: z.boolean().optional() }).parse(body);
    const admin = canManageRequests(user);
    if (!admin && (input.teacherId !== undefined && input.teacherId !== existing.teacherId)) throw new ForbiddenException('Only administrators can change the teacher');
    const startsOn = input.startsOn ?? dateKey(existing.startsOn);
    const endsOn = input.endsOn === undefined ? (existing.endsOn ? dateKey(existing.endsOn) : null) : input.endsOn;
    if (endsOn && endsOn < startsOn) throw new BadRequestException('The end date is before the start date');
    const nextTeacher = admin && input.teacherId ? input.teacherId : existing.teacherId;
    const nextAssistant = input.assistantId === undefined ? existing.assistantId : input.assistantId || null;
    if (nextAssistant && nextAssistant === nextTeacher) throw new BadRequestException('The assistant must be someone other than the teacher');
    await this.assertTeachers([nextTeacher !== existing.teacherId ? nextTeacher : null, nextAssistant !== existing.assistantId ? nextAssistant : null]);
    const updated = await this.prisma.churchClass.update({
      where: { id },
      include: { course: { select: { ethiopianTime: true } } },
      data: {
        courseId: input.courseId,
        name: input.name,
        teacherId: admin ? input.teacherId || undefined : undefined,
        assistantId: input.assistantId === undefined ? undefined : input.assistantId || null,
        location: input.location,
        schedule: input.schedule,
        startsOn: input.startsOn ? new Date(`${input.startsOn}T00:00:00Z`) : undefined,
        endsOn: input.endsOn === undefined ? undefined : input.endsOn ? new Date(`${input.endsOn}T00:00:00Z`) : null,
        status: input.status,
        notes: input.notes,
      },
    });
    let added = 0;
    let removed = 0;
    const timesChanged =
      (input.schedule !== undefined && scheduleText(input.schedule) !== scheduleText((existing.schedule as any) ?? [])) ||
      (input.startsOn !== undefined && input.startsOn !== dateKey(existing.startsOn)) ||
      (input.endsOn !== undefined && input.endsOn !== (existing.endsOn ? dateKey(existing.endsOn) : null));
    if (input.regenerate || input.schedule || input.endsOn !== undefined) {
      // Replace upcoming sessions that nobody has touched: not moved, not cancelled, no attendance.
      const now = new Date();
      // A room set by hand on one session also counts as touched (rooms from the old weekly times do not).
      const slotRooms = new Set(((existing.schedule as Slot[]) ?? []).map((x) => x.location ?? null));
      const candidates = await this.prisma.classSession.findMany({
        where: { classId: id, startsAt: { gte: now }, status: 'SCHEDULED', originalStartsAt: null, topic: null, attendance: { none: {} } },
        select: { id: true, location: true },
      });
      const untouched = candidates.filter((x) => x.location === null || slotRooms.has(x.location)).map((x) => x.id);
      const r = await this.prisma.classSession.deleteMany({ where: { id: { in: untouched } } });
      removed = r.count;
      added = await this.generate(id, (updated.schedule as any) ?? [], startsOn, endsOn, now);
    }
    await this.audit.log(user, 'update', 'ChurchClass', id, { summary: `${updated.name}${added || removed ? ` (sessions: +${added} −${removed})` : ''}` });
    if (nextTeacher !== existing.teacherId) {
      await this.notifications.classChanged(user, [nextTeacher], updated, { kind: 'teacher' });
    }
    // New weekly times or dates: tell the students (and the teacher, if someone else changed it).
    let delivery: Delivery | null = null;
    if (timesChanged && (updated.status === 'ACTIVE' || updated.status === 'PLANNED')) {
      const next = await this.prisma.classSession.findFirst({ where: { classId: id, startsAt: { gte: new Date() }, status: 'SCHEDULED' }, orderBy: { startsAt: 'asc' } });
      const slots = (updated.schedule as Slot[]) ?? [];
      delivery = await this.tellMembers(id, updated.course.ethiopianTime, (ctx) =>
        M.newClassTimes(ctx, { className: updated.name, slots, next, endsOn: updated.endsOn, place: updated.location }),
      );
      await this.notifications.classChanged(user, [updated.teacherId, ...(updated.assistantId ? [updated.assistantId] : [])], updated, { kind: 'times', slots });
    }
    return { ...(await this.get(user, id)), notified: delivery?.sent ?? 0, delivery };
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    if (!canManageRequests(user)) throw new ForbiddenException('Only administrators can delete a class');
    const c = await this.findClass(user, id);
    const held = await this.prisma.classSession.count({ where: { classId: id, status: 'HELD' } });
    if (held) throw new BadRequestException('This class has held sessions with attendance. Mark it completed or cancelled instead.');
    await this.prisma.churchClass.delete({ where: { id } });
    await this.audit.log(user, 'delete', 'ChurchClass', id, { summary: c.name });
    return { ok: true };
  }

  /* --------------------------------------------------------------- members */

  @Post(':id/members')
  async addMember(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.findClass(user, id);
    const input = memberSchema.parse(body);
    const person = await this.prisma.person.findUnique({ where: { id: input.personId }, select: { id: true } });
    if (!person) throw new BadRequestException('This person is not in the register. Register them under People first.');
    const personId = person.id;
    await this.prisma.classMember.upsert({
      where: { classId_personId: { classId: id, personId } },
      create: { classId: id, personId },
      update: { status: 'ENROLLED', completedAt: null },
    });
    await this.audit.log(user, 'update', 'ChurchClass', id, { summary: `Added a member to ${c.name}` });
    return this.get(user, id);
  }

  @Patch(':id/members/:memberId')
  async updateMember(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    await this.findClass(user, id);
    const { status } = z.object({ status: z.enum(['ENROLLED', 'COMPLETED', 'DROPPED']) }).parse(body);
    const m = await this.prisma.classMember.findFirst({ where: { id: memberId, classId: id } });
    if (!m) throw new NotFoundException();
    await this.prisma.classMember.update({ where: { id: memberId }, data: { status, completedAt: status === 'COMPLETED' ? new Date() : null } });
    return this.get(user, id);
  }

  @Delete(':id/members/:memberId')
  async removeMember(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string) {
    assertCan(user, 'classes', 'update');
    await this.findClass(user, id);
    await this.prisma.classMember.deleteMany({ where: { id: memberId, classId: id } });
    return this.get(user, id);
  }

  /** A one-time Telegram link for a class member, to share with them. */
  @Post(':id/members/:memberId/telegram-link')
  @HttpCode(200)
  async memberTelegramLink(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('memberId') memberId: string) {
    assertCan(user, 'classes', 'update');
    await this.findClass(user, id);
    const m = await this.prisma.classMember.findFirst({ where: { id: memberId, classId: id } });
    if (!m) throw new NotFoundException();
    return { url: await this.telegram.linkFor('person', m.personId), enabled: this.telegram.enabled };
  }

  /* -------------------------------------------------------------- sessions */

  @Post(':id/sessions')
  async addSession(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const c = await this.findClass(user, id);
    const input = sessionSchema.parse(body);
    if (input.endsAt && input.endsAt <= input.startsAt) throw new BadRequestException('The session must end after it starts');
    const s = await this.prisma.classSession.create({ data: { classId: id, startsAt: input.startsAt, endsAt: input.endsAt ?? null, topic: input.topic ?? null, location: input.location ?? null } });
    await this.audit.log(user, 'update', 'ChurchClass', id, { summary: `Extra session ${formatChurchTime(s.startsAt)}` });
    const delivery = await this.tellMembers(id, c.course.ethiopianTime, (ctx) =>
      M.extraSession(ctx, { className: c.name, startsAt: s.startsAt, endsAt: s.endsAt, place: s.location ?? c.location, topic: s.topic }),
    );
    return { ...(await this.get(user, id)), notified: delivery.sent, delivery };
  }

  /** Cancel, move (reschedule), restore or edit one session. Members are told on Telegram. */
  @Patch('sessions/:sessionId')
  async changeSession(@CurrentUser() user: AuthUser, @Param('sessionId') sessionId: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const s = await this.findSession(user, sessionId);
    const input = sessionChangeSchema.parse(body);
    const c = s.class;
    const where = s.location ?? c.location;
    let data: Prisma.ClassSessionUpdateInput = {};
    let message: Build | null = null;
    let change: 'cancelled' | 'moved' | 'room' | 'restored' | null = null;
    let changedPlace: string | null = where;

    if (input.action === 'cancel') {
      if (s.status === 'HELD') throw new BadRequestException('This session has already been held');
      data = { status: 'CANCELLED', note: input.note ?? null };
      change = 'cancelled';
      message = (ctx) => M.sessionCancelled(ctx, { className: c.name, startsAt: s.startsAt, endsAt: s.endsAt, place: where }, input.note);
    } else if (input.action === 'reschedule') {
      if (!input.startsAt) throw new BadRequestException('Choose the new date and time');
      if (s.status === 'HELD') throw new BadRequestException('This session has already been held');
      if (input.endsAt && input.endsAt <= input.startsAt) throw new BadRequestException('The session must end after it starts');
      const duration = s.endsAt ? +s.endsAt - +s.startsAt : null;
      const endsAt = input.endsAt !== undefined ? input.endsAt : duration ? new Date(+input.startsAt + duration) : null;
      data = {
        startsAt: input.startsAt,
        endsAt,
        originalStartsAt: s.originalStartsAt ?? s.startsAt,
        status: 'SCHEDULED',
        remindedAt: null,
        note: input.note ?? null,
        ...(input.location !== undefined ? { location: input.location } : {}),
      };
      change = 'moved';
      const newWhere = input.location !== undefined ? input.location ?? c.location : where;
      changedPlace = newWhere;
      const to = input.startsAt;
      message = (ctx) => M.sessionMoved(ctx, { className: c.name, from: s.startsAt, fromEnd: s.endsAt, to, toEnd: endsAt, place: newWhere, note: input.note });
    } else if (input.action === 'room') {
      // Meeting somewhere else this once (or back to the usual place when cleared).
      if (s.status !== 'SCHEDULED') throw new BadRequestException('Only an upcoming session can change room');
      const next = input.location ?? null;
      if ((next ?? c.location) === where) throw new BadRequestException('That is already where this session meets');
      data = { location: next, remindedAt: null, ...(input.note !== undefined ? { note: input.note } : {}) };
      change = 'room';
      const now = next ?? c.location;
      changedPlace = now;
      message = (ctx) => M.roomChanged(ctx, { className: c.name, startsAt: s.startsAt, endsAt: s.endsAt, was: where, place: now, note: input.note });
    } else if (input.action === 'restore') {
      if (s.status !== 'CANCELLED') throw new BadRequestException('Only a cancelled session can be restored');
      data = { status: 'SCHEDULED', note: null, remindedAt: null };
      change = 'restored';
      message = (ctx) => M.sessionRestored(ctx, { className: c.name, startsAt: s.startsAt, endsAt: s.endsAt, place: where, topic: s.topic });
    } else {
      data = {
        ...(input.topic !== undefined ? { topic: input.topic } : {}),
        ...(input.location !== undefined ? { location: input.location } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      };
    }

    await this.prisma.classSession.update({ where: { id: sessionId }, data });
    await this.audit.log(user, `session-${input.action}`, 'ChurchClass', c.id, { summary: `${c.name}: ${input.action} ${formatChurchTime(s.startsAt)}` });
    const delivery = message && input.notify !== false ? await this.tellMembers(c.id, c.course.ethiopianTime, message) : null;
    if (change) {
      const startsAt = change === 'moved' ? input.startsAt! : s.startsAt;
      const endsAt = change === 'moved' ? ((data.endsAt as Date | null | undefined) ?? null) : s.endsAt;
      await this.notifications.classChanged(user, [c.teacherId, ...(c.assistantId ? [c.assistantId] : [])], c, { kind: change, startsAt, endsAt, place: changedPlace });
    }
    return { ...(await this.get(user, c.id)), notified: delivery?.sent ?? 0, delivery };
  }

  @Delete('sessions/:sessionId')
  async deleteSession(@CurrentUser() user: AuthUser, @Param('sessionId') sessionId: string) {
    assertCan(user, 'classes', 'update');
    const s = await this.findSession(user, sessionId);
    const marked = await this.prisma.sessionAttendance.count({ where: { sessionId } });
    if (marked) throw new BadRequestException('Attendance was taken for this session. Cancel it instead.');
    await this.prisma.classSession.delete({ where: { id: sessionId } });
    return this.get(user, s.classId);
  }

  @Put('sessions/:sessionId/attendance')
  async attendance(@CurrentUser() user: AuthUser, @Param('sessionId') sessionId: string, @Body() body: unknown) {
    assertCan(user, 'classes', 'update');
    const s = await this.findSession(user, sessionId);
    if (s.status === 'CANCELLED') throw new BadRequestException('This session was cancelled');
    if (s.startsAt > new Date(Date.now() + 12 * 3600_000)) throw new BadRequestException('Attendance can be taken on the day of the session');
    const { records } = attendanceSchema.parse(body);
    const allowed = new Set((await this.prisma.classMember.findMany({ where: { classId: s.classId }, select: { personId: true } })).map((m) => m.personId));
    const valid = records.filter((r) => allowed.has(r.personId));
    await this.prisma.$transaction([
      ...valid.map((r) =>
        this.prisma.sessionAttendance.upsert({
          where: { sessionId_personId: { sessionId, personId: r.personId } },
          create: { sessionId, personId: r.personId, status: r.status },
          update: { status: r.status },
        }),
      ),
      this.prisma.classSession.update({ where: { id: sessionId }, data: { status: 'HELD' } }),
    ]);
    await this.audit.log(user, 'attendance', 'ChurchClass', s.classId, {
      summary: `${s.class.name}: ${valid.filter((r) => r.status === 'PRESENT').length}/${valid.length} present, ${formatChurchTime(s.startsAt)}`,
    });
    return this.get(user, s.classId);
  }
}
