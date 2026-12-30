import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser, can } from '../auth/permissions';
import { sortByField } from '../common/encrypted-query';
import { optText, reqText } from '../common/validation';
import { PrismaService } from '../prisma.service';
import { StudyService } from './study.service';

const groupSchema = z.object({ name: reqText(80), description: optText(300) });

/** Whole years since a stored birth date, or null. */
export function ageOf(birthDate: string | null, now = new Date()): number | null {
  const d = birthDate ? new Date(birthDate) : null;
  if (!d || Number.isNaN(+d)) return null;
  const before = now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate());
  const age = now.getFullYear() - d.getFullYear() - (before ? 1 : 0);
  return age >= 0 && age < 130 ? age : null;
}

const PERSON = { id: true, fullName: true, phone: true, gender: true, birthDate: true, stage: true, telegramChatId: true } as const;
type Row = { id: string; fullName: string; phone: string | null; gender: string | null; birthDate: string | null; stage: string; telegramChatId: string | null };
const present = (people: Row[]) =>
  sortByField(people.map(({ telegramChatId, birthDate, ...p }) => ({ ...p, age: ageOf(birthDate), telegram: !!telegramChatId })), 'fullName', 'asc');

/** Groups of people from the register, such as the youth. Uses the "people" permission; leaders of classes may see names of groups to invite. */
@Controller('manage/groups')
@UseGuards(AuthGuard)
export class GroupsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly study: StudyService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    if (!can(user, 'people', 'read') && !can(user, 'classes', 'update')) throw new ForbiddenException();
    const groups = await this.prisma.peopleGroup.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { members: true, classes: true } } } });
    return { items: groups.map(({ _count, ...g }) => ({ ...g, people: _count.members, classes: _count.classes })), canCreate: can(user, 'people', 'create') };
  }

  /** Everyone who can be put in a group. */
  @Get('people')
  async people(@CurrentUser() user: AuthUser) {
    assertCan(user, 'people', 'read');
    return present(await this.prisma.person.findMany({ where: { stage: { not: 'INACTIVE' } }, select: PERSON }));
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'people', 'read');
    const g = await this.prisma.peopleGroup.findUnique({
      where: { id },
      include: { members: { select: { person: { select: PERSON } } }, classes: { select: { class: { select: { id: true, title: true, status: true } } } } },
    });
    if (!g) throw new NotFoundException();
    return { ...g, members: present(g.members.map((m) => m.person)), classes: g.classes.map((c) => c.class), canEdit: can(user, 'people', 'update'), canDelete: can(user, 'people', 'delete') };
  }

  private async assertName(name: string, id?: string) {
    const same = await this.prisma.peopleGroup.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
    if (same) throw new BadRequestException({ statusCode: 400, message: 'Validation failed', issues: [{ path: 'name', message: 'There is already a group with this name' }] });
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertCan(user, 'people', 'create');
    const data = groupSchema.parse(body);
    await this.assertName(data.name);
    const g = await this.prisma.peopleGroup.create({ data });
    await this.audit.log(user, 'create', 'PeopleGroup', g.id, { summary: g.name });
    return this.get(user, g.id);
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'people', 'update');
    await this.get(user, id);
    const data = groupSchema.partial().parse(body);
    if (data.name) await this.assertName(data.name, id);
    await this.prisma.peopleGroup.update({ where: { id }, data });
    await this.audit.log(user, 'update', 'PeopleGroup', id, { summary: data.name });
    return this.get(user, id);
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'people', 'delete');
    const g = await this.get(user, id);
    await this.prisma.peopleGroup.delete({ where: { id } });
    await this.audit.log(user, 'delete', 'PeopleGroup', id, { summary: g.name });
    return { ok: true };
  }

  /** Adds people. They also join the open and draft classes this group was invited to. */
  @Post(':id/members')
  @HttpCode(200)
  async add(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'people', 'update');
    const g = await this.get(user, id);
    const { personIds } = z.object({ personIds: z.array(z.string().min(1).max(40)).min(1).max(1000) }).parse(body);
    const known = await this.prisma.person.findMany({ where: { id: { in: personIds } }, select: { id: true } });
    const { count } = await this.prisma.groupMember.createMany({ data: known.map((p) => ({ groupId: id, personId: p.id })), skipDuplicates: true });
    await this.audit.log(user, 'update', 'PeopleGroup', id, { summary: `${g.name}: +${count}` });
    const enrolled = await this.study.enrolGroups({ groupId: id });
    return { ...(await this.get(user, id)), added: count, enrolled };
  }

  /** Takes someone out of the group. They stay in the classes they already joined. */
  @Delete(':id/members/:personId')
  async drop(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('personId') personId: string) {
    assertCan(user, 'people', 'update');
    await this.prisma.groupMember.deleteMany({ where: { groupId: id, personId } });
    return this.get(user, id);
  }
}
