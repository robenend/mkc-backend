import {
  BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Res, UploadedFiles, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Application, Person, PersonStage, Prisma } from '@prisma/client';
import { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser, PERMISSIONS } from '../auth/permissions';
import { inIdOrder, matchesText } from '../common/encrypted-query';
import { decryptOrNull, encrypt } from '../common/crypto';
import { optId, optText, pageParams, str } from '../common/validation';
import { sniffMatches } from '../media/media.controller';
import { StorageService } from '../media/storage.service';
import { NotificationService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma.service';
import { StudyService } from '../study/study.service';
import { TelegramService } from '../telegram/telegram.service';
import { findPeopleByPhone } from '../common/phone';
import { APPLICATION_SCHEMAS, DOCUMENT_TYPES, MAX_DOCUMENT_BYTES, MAX_DOCUMENTS } from './forms';

const typeSchema = z.enum(['MEMBERSHIP', 'BAPTISM', 'TRANSFER']);
/** Also those that only come from the Telegram bot. */
const anyTypeSchema = z.enum([...typeSchema.options, 'REGISTRATION']);

export { findPeopleByPhone, normalizePhone } from '../common/phone';

/** Roles told about new applications: those who may review them. */
const REVIEWER_ROLES = (Object.keys(PERMISSIONS) as (keyof typeof PERMISSIONS)[]).filter((r) => PERMISSIONS[r].applications?.includes('update'));

/** Public endpoint for the membership, baptism and transfer forms. */
@Controller('public/applications')
export class PublicApplicationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifications: NotificationService,
  ) {}

  @Post()
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(FilesInterceptor('documents', MAX_DOCUMENTS, { limits: { fileSize: MAX_DOCUMENT_BYTES, files: MAX_DOCUMENTS } }))
  async submit(@Body() body: Record<string, unknown>, @UploadedFiles() files: Express.Multer.File[] = []) {
    // Multipart: the answers arrive as one JSON field so types (booleans) survive.
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(String(body.data ?? '{}'));
    } catch {
      throw new BadRequestException('Invalid form data');
    }
    if (raw.website || (typeof raw.elapsedMs === 'number' && raw.elapsedMs < 3000)) return { ok: true }; // likely spam
    const type = typeSchema.parse(raw.type);
    const answers = APPLICATION_SCHEMAS[type].parse(raw) as Record<string, any>;

    for (const f of files) {
      if (!DOCUMENT_TYPES[f.mimetype] || !sniffMatches(f.mimetype, f.buffer)) {
        throw new BadRequestException(`“${f.originalname}” is not a PDF, JPG or PNG file`);
      }
    }
    if (type === 'TRANSFER' && answers.letter === 'UPLOAD' && files.length === 0) {
      throw new BadRequestException({ statusCode: 400, message: 'Validation failed', issues: [{ path: 'documents', message: 'Attach your transfer letter, or choose to bring it in person' }] });
    }

    const { consent, ...stored } = answers;
    const app = await this.prisma.application.create({
      data: { type, fullName: answers.fullName, phone: answers.phone, email: answers.email ?? null, answersEnc: encrypt(JSON.stringify(stored)) },
    });
    for (const f of files) {
      const key = `private/applications/${app.id}/${randomBytes(16).toString('hex')}.bin`;
      await this.storage.putPrivate(key, f.buffer);
      await this.prisma.applicationDocument.create({
        data: { applicationId: app.id, fileName: f.originalname.slice(0, 200), mimeType: f.mimetype, size: f.size, storageKey: key },
      });
    }
    await this.notifications.applicationReceived(app, REVIEWER_ROLES);
    return { ok: true };
  }
}

const decisionSchema = z.object({
  decision: z.enum(['approve', 'decline']),
  note: optText(2000),
  /** Link to someone already in the register instead of creating a new person. */
  personId: optId(),
  /** Put them in this group at the same time. */
  groupId: optId(),
});

const updateSchema = z.object({
  status: z.enum(['NEW', 'IN_REVIEW']).optional(),
  note: optText(2000),
});

const STAGE_RANK: Record<PersonStage, number> = { VISITOR: 0, INACTIVE: 0, ATTENDER: 1, NEW_BELIEVER: 2, MEMBER: 3 };
const toDate = (v: unknown) => (typeof v === 'string' && v ? new Date(`${v}T00:00:00Z`) : null);

@Controller('manage/applications')
@UseGuards(AuthGuard)
export class ManageApplicationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly telegram: TelegramService,
    private readonly study: StudyService,
  ) {}

  private present(a: any) {
    const { answersEnc, reviewNoteEnc, documents, telegramChatId: _chat, ...rest } = a;
    let answers: Record<string, unknown> = {};
    try {
      answers = JSON.parse(decryptOrNull(answersEnc) ?? '{}');
    } catch {
      answers = {};
    }
    return {
      ...rest,
      answers,
      reviewNote: decryptOrNull(reviewNoteEnc),
      documents: (documents ?? []).map((d: any) => ({ id: d.id, fileName: d.fileName, mimeType: d.mimeType, size: d.size, createdAt: d.createdAt })),
    };
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'applications', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 25);
    const and: Prisma.ApplicationWhereInput[] = [];
    const type = str(query.type);
    if (type) and.push({ type: anyTypeSchema.parse(type) });
    const status = str(query.status);
    if (status === 'OPEN') and.push({ status: { in: ['NEW', 'IN_REVIEW'] } });
    else if (status) and.push({ status: status as any });
    const q = str(query.q);
    const where = { AND: and };
    const select = { id: true, type: true, status: true, fullName: true, phone: true, createdAt: true, reviewedAt: true, _count: { select: { documents: true } } } as const;
    const orderBy = { createdAt: 'desc' } as const;
    const findPage = async () => {
      if (!q) {
        const [items, total] = await Promise.all([
          this.prisma.application.findMany({ where, orderBy, skip, take, select }),
          this.prisma.application.count({ where }),
        ]);
        return { items, total };
      }
      // Names and phones are encrypted, so they are searched here rather than in the database.
      const all = await this.prisma.application.findMany({ where, orderBy, select: { id: true, fullName: true, phone: true } });
      const ids = all.filter((a) => matchesText(a, ['fullName', 'phone'], q)).map((a) => a.id);
      return { items: await inIdOrder(ids.slice(skip, skip + take), (w) => this.prisma.application.findMany({ where: w, select })), total: ids.length };
    };
    const [{ items, total }, open] = await Promise.all([
      findPage(),
      this.prisma.application.groupBy({ by: ['type'], where: { status: { in: ['NEW', 'IN_REVIEW'] } }, _count: { _all: true } }),
    ]);
    return { items, total, page, pageSize, open: Object.fromEntries(open.map((o) => [o.type, o._count._all])) };
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'applications', 'read');
    const a = await this.prisma.application.findUnique({
      where: { id },
      include: { documents: true, person: { select: { id: true, fullName: true, stage: true } }, reviewedBy: { select: { id: true, name: true } } },
    });
    if (!a) throw new NotFoundException();
    await this.audit.log(user, 'view', 'Application', id, { summary: `${a.type} application viewed` });
    // People already in the register with the same phone number, to avoid duplicates.
    const matches = (await findPeopleByPhone(this.prisma, a.phone)).map(({ id, fullName, phone, stage }) => ({ id, fullName, phone, stage }));
    return { ...this.present(a), matches, canDecide: true };
  }

  @Get(':id/documents/:docId')
  async document(@CurrentUser() user: AuthUser, @Param('id') id: string, @Param('docId') docId: string, @Res() res: Response) {
    assertCan(user, 'applications', 'read');
    const doc = await this.prisma.applicationDocument.findFirst({ where: { id: docId, applicationId: id } });
    if (!doc) throw new NotFoundException();
    const bytes = await this.storage.getPrivate(doc.storageKey);
    await this.audit.log(user, 'view', 'ApplicationDocument', doc.id, { summary: `Opened ${doc.fileName}` });
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`);
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(bytes);
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'applications', 'update');
    const input = updateSchema.parse(body);
    const a = await this.prisma.application.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    if (a.status === 'APPROVED' || a.status === 'DECLINED') throw new BadRequestException('This application has already been decided.');
    const updated = await this.prisma.application.update({
      where: { id },
      data: { status: input.status, reviewNoteEnc: input.note === undefined ? undefined : input.note ? encrypt(input.note) : null },
      include: { documents: true, person: { select: { id: true, fullName: true, stage: true } }, reviewedBy: { select: { id: true, name: true } } },
    });
    await this.audit.log(user, 'update', 'Application', id, { summary: `Application ${input.status ?? 'note'} updated` });
    return this.present(updated);
  }

  /** Approve (adds or updates the person in the register) or decline. */
  @Post(':id/decision')
  @HttpCode(200)
  async decide(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'applications', 'update');
    const { decision, note, personId, groupId } = decisionSchema.parse(body);
    const app = await this.prisma.application.findUnique({ where: { id } });
    if (!app) throw new NotFoundException();
    if (app.status === 'APPROVED' || app.status === 'DECLINED') throw new BadRequestException('This application has already been decided.');
    const answers = JSON.parse(decryptOrNull(app.answersEnc) ?? '{}');

    let person: Person | null = null;
    if (decision === 'approve') {
      const existing = personId ? await this.prisma.person.findUnique({ where: { id: personId } }) : null;
      if (personId && !existing) throw new BadRequestException('That person is no longer in the register');
      if (groupId && !(await this.prisma.peopleGroup.count({ where: { id: groupId } }))) throw new BadRequestException('That group no longer exists');
      person = await this.applyToPerson(app.type, answers, existing);
    }
    const updated = await this.prisma.application.update({
      where: { id },
      data: {
        status: decision === 'approve' ? 'APPROVED' : 'DECLINED',
        reviewedById: user.id,
        reviewedAt: new Date(),
        personId: person?.id,
        ...(note !== undefined ? { reviewNoteEnc: note ? encrypt(note) : null } : {}),
      },
      include: { documents: true, person: { select: { id: true, fullName: true, stage: true } }, reviewedBy: { select: { id: true, name: true } } },
    });
    await this.audit.log(user, decision, 'Application', id, { summary: `${app.type} application ${decision === 'approve' ? 'approved' : 'declined'}: ${app.fullName}` });
    // Told only now that everything is saved. A message that cannot be delivered does not undo the decision.
    if (person && groupId) await this.prisma.groupMember.createMany({ data: [{ groupId, personId: person.id }], skipDuplicates: true });
    if (app.telegramChatId) {
      if (person) await this.telegram.connectApproved(person, app.telegramChatId, app.language);
      else await this.telegram.tellDeclined(app.telegramChatId, app.language);
    }
    if (person && groupId) await this.study.enrolGroups({ groupId });
    return this.present(updated);
  }

  /** Creates or fills in the person record from the answers. Never downgrades a stage or overwrites known details. */
  private async applyToPerson(type: Application['type'], a: Record<string, any>, existing: Person | null) {
    const now = new Date();
    const baptized = a.baptized === 'yes';
    const stage: PersonStage = type === 'BAPTISM' ? 'NEW_BELIEVER' : type === 'REGISTRATION' ? 'ATTENDER' : 'MEMBER';
    const keep = <T>(current: T | null | undefined, next: T | null | undefined) => current ?? next ?? null;
    const data = {
      fullName: existing?.fullName ?? a.fullName,
      gender: keep(existing?.gender, a.gender),
      birthDate: keep(existing?.birthDate, toDate(a.birthDate)?.toISOString()),
      phone: keep(existing?.phone, a.phone),
      telegramPhone: keep(existing?.telegramPhone, a.telegramPhone),
      email: keep(existing?.email, a.email),
      area: keep(existing?.area, a.area),
      address: keep(existing?.address, a.address),
      maritalStatus: keep(existing?.maritalStatus, a.maritalStatus),
      occupation: keep(existing?.occupation, a.occupation),
      stage: existing && STAGE_RANK[existing.stage] >= STAGE_RANK[stage] ? existing.stage : stage,
      consentContact: true,
      ...(type === 'MEMBERSHIP' || type === 'TRANSFER' ? { membershipDate: existing?.membershipDate ?? now } : {}),
      ...(baptized ? { baptized: true, baptismDate: keep(existing?.baptismDate, toDate(a.baptismDate)), baptismChurch: keep(existing?.baptismChurch, a.baptismChurch) } : {}),
      ...(type === 'TRANSFER' ? { previousChurch: keep(existing?.previousChurch, a.previousChurch) } : {}),
    };
    return existing ? this.prisma.person.update({ where: { id: existing.id }, data }) : this.prisma.person.create({ data });
  }
}
