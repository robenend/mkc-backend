import { BadRequestException, Body, CanActivate, Controller, createParamDecorator, ExecutionContext, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { SettingsService } from '../settings/settings.service';
import { resolveLanguage } from '../telegram/messages';
import { telegramUserId } from './init-data';
import { grade, openWeeks, Question, studentView } from './rules';

interface Student { id: string; fullName: string; language: string | null }

/** The register person whose Telegram opened the Mini App. In private chats the chat id is the user's id. */
@Injectable()
export class StudentGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const id = telegramUserId(String(req.headers['x-telegram-init-data'] ?? ''), config.telegram.token);
    if (!id) throw new UnauthorizedException('Open this page again from the church bot in Telegram.');
    const person = await this.prisma.person.findUnique({ where: { telegramChatId: id }, select: { id: true, fullName: true, language: true } });
    if (!person) throw new ForbiddenException({ statusCode: 403, code: 'NOT_CONNECTED', message: 'Connect your phone number first.' });
    req.student = person;
    return true;
  }
}
const CurrentStudent = createParamDecorator((_: unknown, ctx: ExecutionContext): Student => ctx.switchToHttp().getRequest().student);

/** Weeks and items in order, without lesson texts or questions. */
const OUTLINE = {
  weeks: {
    orderBy: { position: 'asc' },
    select: { id: true, title: true, summary: true, items: { orderBy: { position: 'asc' }, select: { id: true, kind: true, title: true } } },
  },
} as const;

/** The Telegram Mini App: a student's own classes, lessons and quizzes. */
@Controller('learn')
@UseGuards(StudentGuard)
// Many students share one address (church Wi-Fi, mobile networks), so allow more than the usual limit.
@Throttle({ default: { limit: 1500, ttl: 60_000 } })
export class LearnController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  @Get('me')
  async me(@CurrentStudent() student: Student) {
    const [mine, open, settings] = await Promise.all([
      this.prisma.studyMember.findMany({
        where: { personId: student.id, status: { not: 'DROPPED' }, class: { status: { not: 'DRAFT' } } },
        orderBy: { joinedAt: 'desc' },
        include: { class: { include: OUTLINE }, progress: { where: { doneAt: { not: null } }, select: { itemId: true } } },
      }),
      this.prisma.studyClass.findMany({
        where: { status: 'OPEN', selfJoin: true, members: { none: { personId: student.id } } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, title: true, description: true, imageUrl: true, startsOn: true, _count: { select: { weeks: true } } },
      }),
      this.settings.all() as Promise<Record<string, any>>,
    ]);
    const now = new Date();
    return {
      name: student.fullName.split(/\s+/)[0],
      language: resolveLanguage(student.language, settings.localization),
      church: settings.organization?.shortName || settings.organization?.name || '',
      classes: mine.map(({ class: c, progress, status }) => {
        const v = studentView(c, new Set(progress.map((p) => p.itemId)), now);
        return { id: c.id, title: c.title, imageUrl: c.imageUrl, closed: c.status === 'CLOSED', completed: status === 'COMPLETED', percent: v.percent, finished: v.finished, total: v.total, weeks: c.weeks.length };
      }),
      open: open.map(({ _count, ...c }) => ({ ...c, weeks: _count.weeks })),
    };
  }

  /** The student's place in a class, or 404. */
  private async membership(student: Student, classId: string) {
    const m = await this.prisma.studyMember.findFirst({
      where: { classId, personId: student.id, status: { not: 'DROPPED' }, class: { status: { not: 'DRAFT' } } },
      include: { class: { include: { ...OUTLINE, leader: { select: { name: true } } } }, progress: true },
    });
    if (!m) throw new NotFoundException('This class is not available.');
    return m;
  }

  private async present(student: Student, classId: string) {
    const m = await this.membership(student, classId);
    const c = m.class;
    const view = studentView(c, new Set(m.progress.filter((p) => p.doneAt).map((p) => p.itemId)), new Date());
    const scores = new Map(m.progress.map((p) => [p.itemId, p.bestScore]));
    return {
      id: c.id, title: c.title, description: c.description, imageUrl: c.imageUrl, passPercent: c.passPercent, leader: c.leader?.name ?? null,
      closed: c.status === 'CLOSED', completed: m.status === 'COMPLETED',
      percent: view.percent, finished: view.finished, total: view.total, nextId: view.nextId,
      weeks: c.weeks.map((w, i) => ({
        ...w, opensAt: view.weeks[i].opensAt, started: view.weeks[i].started,
        items: w.items.map((item, k) => ({ ...item, ...view.weeks[i].items[k], score: scores.get(item.id) ?? null })),
      })),
    };
  }

  @Get('classes/:id')
  get(@CurrentStudent() student: Student, @Param('id') id: string) {
    return this.present(student, id);
  }

  @Post('classes/:id/join')
  @HttpCode(200)
  async join(@CurrentStudent() student: Student, @Param('id') id: string) {
    const c = await this.prisma.studyClass.findFirst({ where: { id, status: 'OPEN', selfJoin: true }, include: OUTLINE });
    if (!c) throw new NotFoundException('This class is not available.');
    // Someone the leader removed from the class stays removed.
    await this.prisma.studyMember.upsert({
      where: { classId_personId: { classId: id, personId: student.id } },
      create: { classId: id, personId: student.id, notifiedWeek: openWeeks(c, new Date()) },
      update: {},
    });
    return this.present(student, id);
  }

  /** One lesson or quiz the student may open now. */
  private async item(student: Student, itemId: string) {
    const item = await this.prisma.studyItem.findUnique({ where: { id: itemId }, include: { week: { select: { classId: true } } } });
    if (!item) throw new NotFoundException('This lesson is no longer available.');
    const m = await this.membership(student, item.week.classId);
    const view = studentView(m.class, new Set(m.progress.filter((p) => p.doneAt).map((p) => p.itemId)), new Date());
    if (!view.weeks.some((w) => w.items.some((i) => i.id === itemId && i.open))) throw new ForbiddenException('Finish the lessons before this one first.');
    return { item, member: m, progress: m.progress.find((p) => p.itemId === itemId) ?? null };
  }

  @Get('items/:id')
  async open(@CurrentStudent() student: Student, @Param('id') id: string) {
    const { item, member, progress } = await this.item(student, id);
    const done = !!progress?.doneAt;
    return {
      id: item.id, classId: member.classId, kind: item.kind, title: item.title, passage: item.passage, body: item.body, videoUrl: item.videoUrl, fileUrl: item.fileUrl,
      done, closed: member.class.status === 'CLOSED', bestScore: progress?.bestScore ?? null, attempts: progress?.attempts ?? 0, passPercent: member.class.passPercent,
      // The right answers are only sent once the quiz has been passed.
      questions: (item.questions as unknown as Question[]).map((q) => ({ id: q.id, text: q.text, options: q.options, ...(done ? { answer: q.answer, explanation: q.explanation ?? null } : {}) })),
    };
  }

  private assertOpen(status: string) {
    if (status !== 'OPEN') throw new BadRequestException('This class has ended. You can still read the lessons you finished.');
  }

  @Post('items/:id/done')
  @HttpCode(200)
  async done(@CurrentStudent() student: Student, @Param('id') id: string) {
    const { item, member, progress } = await this.item(student, id);
    if (item.kind !== 'LESSON') throw new BadRequestException('Answer the quiz to finish it.');
    if (!progress?.doneAt) {
      this.assertOpen(member.class.status);
      await this.prisma.studyProgress.upsert({
        where: { memberId_itemId: { memberId: member.id, itemId: id } },
        create: { memberId: member.id, itemId: id, doneAt: new Date() },
        update: { doneAt: new Date() },
      });
    }
    return this.after(student, member.id, member.classId);
  }

  @Post('items/:id/answers')
  @HttpCode(200)
  async answers(@CurrentStudent() student: Student, @Param('id') id: string, @Body() body: unknown) {
    const { item, member, progress } = await this.item(student, id);
    if (item.kind !== 'QUIZ') throw new BadRequestException('This is not a quiz.');
    this.assertOpen(member.class.status);
    const questions = item.questions as unknown as Question[];
    // Answers are given by question, so a quiz edited in the meantime is never marked against the wrong one.
    const { answers } = z.object({ answers: z.record(z.string().max(40), z.number().int().min(0).max(5)) }).parse(body);
    if (questions.some((q) => answers[q.id] === undefined)) throw new BadRequestException('This quiz has changed. Open it again to see the new questions.');
    const result = grade(questions, questions.map((q) => answers[q.id]), member.class.passPercent);
    const passed = result.passed || !!progress?.doneAt;
    await this.prisma.studyProgress.upsert({
      where: { memberId_itemId: { memberId: member.id, itemId: id } },
      create: { memberId: member.id, itemId: id, attempts: 1, bestScore: result.score, doneAt: result.passed ? new Date() : null },
      update: { attempts: { increment: 1 }, bestScore: Math.max(result.score, progress?.bestScore ?? 0), ...(result.passed && !progress?.doneAt ? { doneAt: new Date() } : {}) },
    });
    return {
      passed: result.passed, score: result.score, correct: result.correct, total: questions.length,
      questions: questions.map((q, i) => ({ id: q.id, right: result.right[i], ...(passed ? { answer: q.answer, explanation: q.explanation ?? null } : {}) })),
      class: await this.after(student, member.id, member.classId),
    };
  }

  /** Notes the activity, completes the class when everything is done, and returns where the student is now. */
  private async after(student: Student, memberId: string, classId: string) {
    const [total, finished] = await Promise.all([
      this.prisma.studyItem.count({ where: { week: { classId } } }),
      this.prisma.studyProgress.count({ where: { memberId, doneAt: { not: null } } }),
    ]);
    const now = new Date();
    await this.prisma.studyMember.update({ where: { id: memberId }, data: { lastActiveAt: now } });
    if (finished >= total) await this.prisma.studyMember.updateMany({ where: { id: memberId, status: 'ENROLLED' }, data: { status: 'COMPLETED', completedAt: now } });
    return this.present(student, classId);
  }
}
