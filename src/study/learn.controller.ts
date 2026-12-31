import { BadRequestException, Body, CanActivate, Controller, createParamDecorator, ExecutionContext, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post, Query, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { SettingsService } from '../settings/settings.service';
import { fromTelegramLanguage, resolveLanguage } from '../telegram/messages';
import { TelegramUser, telegramUser } from './init-data';
import { BibleLang } from './bible';
import { BibleService } from './bible.service';
import { StudyService } from './study.service';
import { grade, openWeeks, Question, studentView } from './rules';

/** Someone in the register, or a guest: anyone on Telegram, for classes open to everyone. */
interface Student { personId: string | null; guestId: string | null; user: TelegramUser; name: string; language: string | null }

const bibleLang = (lang: string | undefined, s: Student): BibleLang => [lang, s.language].find((l) => l === 'en' || l === 'am' || l === 'om') as BibleLang | undefined ?? 'am';

/** Matches this student's own places in classes. */
const own = (s: Student) => (s.personId ? { personId: s.personId } : { guestId: s.guestId ?? 'none' });
/** Classes they can join by themselves. */
const joinable = (s: Student) => ({ status: 'OPEN' as const, access: { in: s.personId ? (['REGISTER', 'EVERYONE'] as const).slice() : (['EVERYONE'] as const).slice() } });

/** Who opened the Mini App, by their Telegram account. In private chats the chat id is the user's id. */
@Injectable()
export class StudentGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const user = telegramUser(String(req.headers['x-telegram-init-data'] ?? ''), config.telegram.token);
    if (!user) throw new UnauthorizedException('Open this page again from the church bot in Telegram.');
    const person = await this.prisma.person.findUnique({ where: { telegramChatId: user.id }, select: { id: true, fullName: true, language: true } });
    const guest = person ? null : await this.prisma.studyGuest.findUnique({ where: { telegramId: user.id }, select: { id: true, language: true } });
    const student: Student = { personId: person?.id ?? null, guestId: guest?.id ?? null, user, name: person?.fullName ?? user.name, language: person ? person.language : guest?.language ?? fromTelegramLanguage(user.language) };
    req.student = student;
    return true;
  }
}
const CurrentStudent = createParamDecorator((_: unknown, ctx: ExecutionContext): Student => ctx.switchToHttp().getRequest().student);

/** Weeks and items in order, with the Bible readings but without lesson texts or questions. */
const OUTLINE = {
  weeks: {
    orderBy: { position: 'asc' },
    select: { id: true, title: true, summary: true, items: { orderBy: { position: 'asc' }, select: { id: true, kind: true, title: true, passage: true } } },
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
    private readonly study: StudyService,
    private readonly bible: BibleService,
  ) {}

  @Get('me')
  async me(@CurrentStudent() student: Student, @Query('lang') lang?: string) {
    const [mine, open, settings, colours, groups] = await Promise.all([
      this.prisma.studyMember.findMany({
        where: { ...own(student), status: { not: 'DROPPED' }, class: { status: { in: ['OPEN', 'CLOSED'] } } },
        orderBy: { joinedAt: 'desc' },
        include: { class: { include: OUTLINE }, progress: { where: { doneAt: { not: null } }, select: { itemId: true, bestScore: true } } },
      }),
      this.prisma.studyClass.findMany({
        where: { ...joinable(student), members: { none: own(student) } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, title: true, description: true, imageUrl: true, startsOn: true, _count: { select: { weeks: true } } },
      }),
      this.settings.all() as Promise<Record<string, any>>,
      this.colours(),
      student.personId ? this.prisma.peopleGroup.findMany({ where: { members: { some: { personId: student.personId } } }, orderBy: { name: 'asc' }, select: { name: true } }) : [],
    ]);
    // Nothing for someone the church does not know yet: ask them to connect.
    if (!student.personId && !mine.length && !open.length) throw new ForbiddenException({ statusCode: 403, code: 'NOT_CONNECTED', message: 'Connect your phone number first.' });
    const language = resolveLanguage(student.language, settings.localization);
    await this.study.localize(lang ?? language, [...mine.map((m) => m.class), ...open]);
    const now = new Date();
    return {
      connected: !!student.personId,
      name: student.name.split(/\s+/)[0],
      language,
      groups: groups.map((g) => g.name),
      church: settings.organization?.shortName || settings.organization?.name || '',
      // What they have done across all classes, for their own page.
      stats: {
        lessons: mine.reduce((n, m) => n + m.progress.filter((p) => p.bestScore === null).length, 0),
        quizzes: mine.reduce((n, m) => n + m.progress.filter((p) => p.bestScore !== null).length, 0),
        perfect: mine.reduce((n, m) => n + m.progress.filter((p) => p.bestScore === 100).length, 0),
        weeks: mine.reduce((n, m) => { const done = new Set(m.progress.map((p) => p.itemId)); return n + m.class.weeks.filter((w) => w.items.length && w.items.every((i) => done.has(i.id))).length; }, 0),
        classes: mine.filter((m) => m.status === 'COMPLETED').length,
      },
      classes: mine.map(({ class: c, progress, status }) => {
        const v = studentView(c, new Set(progress.map((p) => p.itemId)), now);
        const state = new Map(v.weeks.flatMap((w) => w.items.map((i) => [i.id, i])));
        const steps = c.weeks.flatMap((w) => w.items.map((i) => ({ ...i, ...state.get(i.id)! })));
        return { id: c.id, colour: colours.get(c.id) ?? 0, title: c.title, imageUrl: c.imageUrl, closed: c.status === 'CLOSED', completed: status === 'COMPLETED', percent: v.percent, finished: v.finished, total: v.total, weeks: c.weeks.length, nextId: v.nextId, steps };
      }),
      open: open.map(({ _count, ...c }) => ({ ...c, colour: colours.get(c.id) ?? 0, weeks: _count.weeks })),
    };
  }

  /** Each class keeps its own colour: its place among all classes, so the first five all differ. */
  private async colours(): Promise<Map<string, number>> {
    const all = await this.prisma.studyClass.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    return new Map(all.map((c, i) => [c.id, i % 5]));
  }

  /** The student's place in a class, or 404. */
  private async membership(student: Student, classId: string) {
    const m = await this.prisma.studyMember.findFirst({
      where: { classId, ...own(student), status: { not: 'DROPPED' }, class: { status: { in: ['OPEN', 'CLOSED'] } } },
      include: { class: { include: { ...OUTLINE, leader: { select: { name: true } } } }, progress: true },
    });
    if (!m) throw new NotFoundException('This class is not available.');
    return m;
  }

  private async present(student: Student, classId: string, lang?: string) {
    const m = await this.membership(student, classId);
    const c = m.class;
    await this.study.localize(lang, [c]);
    const view = studentView(c, new Set(m.progress.filter((p) => p.doneAt).map((p) => p.itemId)), new Date());
    const scores = new Map(m.progress.map((p) => [p.itemId, p.bestScore]));
    return {
      id: c.id, colour: (await this.colours()).get(c.id) ?? 0, title: c.title, description: c.description, imageUrl: c.imageUrl, passPercent: c.passPercent, leader: c.leader?.name ?? null,
      closed: c.status === 'CLOSED', completed: m.status === 'COMPLETED',
      percent: view.percent, finished: view.finished, total: view.total, nextId: view.nextId,
      weeks: c.weeks.map((w, i) => ({
        ...w, opensAt: view.weeks[i].opensAt, started: view.weeks[i].started,
        items: w.items.map((item, k) => ({ ...item, ...view.weeks[i].items[k], score: scores.get(item.id) ?? null })),
      })),
    };
  }

  @Get('classes/:id')
  get(@CurrentStudent() student: Student, @Param('id') id: string, @Query('lang') lang?: string) {
    return this.present(student, id, lang);
  }

  @Post('classes/:id/join')
  @HttpCode(200)
  async join(@CurrentStudent() student: Student, @Param('id') id: string, @Query('lang') lang?: string) {
    const c = await this.prisma.studyClass.findFirst({ where: { id, ...joinable(student) }, include: OUTLINE });
    if (!c) throw new NotFoundException('This class is not available.');
    // Someone the leader removed from the class stays removed.
    if (!student.personId && !student.guestId) {
      const { id: telegramId, name } = student.user;
      student.guestId = (await this.prisma.studyGuest.upsert({ where: { telegramId }, create: { telegramId, name, language: student.language }, update: {} })).id;
    }
    const { personId, guestId } = student;
    const create = { classId: id, personId, guestId, notifiedWeek: openWeeks(c, new Date()) };
    await this.prisma.studyMember.upsert({
      where: personId ? { classId_personId: { classId: id, personId } } : { classId_guestId: { classId: id, guestId: guestId! } },
      create,
      update: {},
    });
    return this.present(student, id, lang);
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
  async open(@CurrentStudent() student: Student, @Param('id') id: string, @Query('lang') lang?: string) {
    const { item, member, progress } = await this.item(student, id);
    // Before translating: the reading is looked up as the leader wrote it.
    const verses = !!(await this.bible.checked(item.passage, bibleLang(lang, student)));
    await Promise.all([this.translateItem(lang, member.classId, item), this.study.localize(lang, [member.class])]);
    const done = !!progress?.doneAt;
    return {
      id: item.id, classId: member.classId, classTitle: member.class.title, week: member.class.weeks.findIndex((w) => w.id === item.weekId) + 1, colour: (await this.colours()).get(member.classId) ?? 0, kind: item.kind, title: item.title, passage: item.passage, body: item.body, videoUrl: item.videoUrl, fileUrl: item.fileUrl,
      // Whether the reading can be opened inside the lesson.
      verses,
      done, closed: member.class.status === 'CLOSED', bestScore: progress?.bestScore ?? null, attempts: progress?.attempts ?? 0, passPercent: member.class.passPercent,
      // The right answers are only sent once the quiz has been passed.
      questions: (item.questions as unknown as Question[]).map((q) => ({ id: q.id, text: q.text, options: q.options, ...(done ? { answer: q.answer, explanation: q.explanation ?? null } : {}) })),
    };
  }

  /** The verses of a lesson's Bible reading, in the language they read in. */
  @Get('items/:id/verses')
  async verses(@CurrentStudent() student: Student, @Param('id') id: string, @Query('lang') lang?: string) {
    const { item } = await this.item(student, id);
    const text = await this.bible.checked(item.passage, bibleLang(lang, student));
    if (!text) throw new NotFoundException('This reading cannot be shown here. Please read it in your own Bible.');
    return text;
  }

  private async translateItem(lang: string | undefined, classId: string, item: { id: string }) {
    await this.study.localize(lang, [{ id: classId, weeks: [{ id: '', items: [item] }] }]);
  }

  private assertOpen(status: string) {
    if (status !== 'OPEN') throw new BadRequestException('This class has ended. You can still read the lessons you finished.');
  }

  @Post('items/:id/done')
  @HttpCode(200)
  async done(@CurrentStudent() student: Student, @Param('id') id: string, @Query('lang') lang?: string) {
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
    return this.after(student, member.id, member.classId, lang);
  }

  @Post('items/:id/answers')
  @HttpCode(200)
  async answers(@CurrentStudent() student: Student, @Param('id') id: string, @Body() body: unknown, @Query('lang') lang?: string) {
    const { item, member, progress } = await this.item(student, id);
    if (item.kind !== 'QUIZ') throw new BadRequestException('This is not a quiz.');
    this.assertOpen(member.class.status);
    await this.translateItem(lang, member.classId, item);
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
      class: await this.after(student, member.id, member.classId, lang),
    };
  }

  /** Notes the activity, completes the class when everything is done, and returns where the student is now. */
  private async after(student: Student, memberId: string, classId: string, lang?: string) {
    const [total, finished] = await Promise.all([
      this.prisma.studyItem.count({ where: { week: { classId } } }),
      this.prisma.studyProgress.count({ where: { memberId, doneAt: { not: null } } }),
    ]);
    const now = new Date();
    await this.prisma.studyMember.update({ where: { id: memberId }, data: { lastActiveAt: now } });
    if (finished >= total) await this.prisma.studyMember.updateMany({ where: { id: memberId, status: 'ENROLLED' }, data: { status: 'COMPLETED', completedAt: now } });
    return this.present(student, classId, lang);
  }
}
