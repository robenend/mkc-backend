import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Submission } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { Role } from '@prisma/client';
import {
  assertBranchAccess, assertCan, AuthUser, can, canManageRequests, canSeeRestricted, PERMISSIONS, requestVisibilityWhere, RESTRICTED_DATA_ROLES,
} from '../auth/permissions';
import { NotificationService } from '../notifications/notifications.service';
import { sortByField } from '../common/encrypted-query';
import { decryptOrNull, encrypt } from '../common/crypto';
import { optEmail, optId, optText, pageParams, str } from '../common/validation';
import { PrismaService } from '../prisma.service';

const submitSchema = z.object({
  type: z.enum(['CONTACT', 'VOLUNTEER', 'PRAYER']),
  name: optText(120),
  email: optEmail(),
  phone: optText(50),
  subject: optText(200),
  message: z.string().trim().min(5, 'Please write a little more').max(5000),
  branchId: optId(),
  /** Submitter asks that only senior pastoral staff see this. */
  confidential: z.boolean().default(false),
  consent: z.literal(true, { errorMap: () => ({ message: 'Please agree to how we will use your information' }) }),
  /** Honeypot: hidden from people, filled by bots. */
  website: z.string().max(0).optional().or(z.literal('')),
  /** Milliseconds the form was open; very fast submissions are bots. */
  elapsedMs: z.number().optional(),
});

/** Public form endpoint. Message text is encrypted before it is stored. */
@Controller('public/submissions')
export class PublicSubmissionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  @Post()
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async submit(@Body() body: unknown) {
    const input = submitSchema.parse(body);
    if (input.website || (input.elapsedMs !== undefined && input.elapsedMs < 2000)) {
      return { ok: true }; // looks like spam: accept silently, store nothing
    }
    if (input.type !== 'PRAYER' && !input.email && !input.phone) {
      throw new BadRequestException('Please give an email address or phone number so we can reply');
    }
    if (input.type !== 'PRAYER' && !input.name) throw new BadRequestException('Please tell us your name');
    if (input.branchId) {
      const branch = await this.prisma.branch.findFirst({ where: { id: input.branchId, enabled: true } });
      if (!branch) throw new BadRequestException('Unknown branch');
    }
    const created = await this.prisma.submission.create({
      data: {
        type: input.type,
        name: input.name,
        email: input.email,
        phone: input.phone,
        subject: input.subject,
        messageEnc: encrypt(input.message),
        branchId: input.branchId,
        restricted: input.confidential,
        consent: input.consent,
      },
    });
    await this.notifications.requestReceived(created);
    return { ok: true };
  }
}

const updateSchema = z.object({
  status: z.enum(['NEW', 'IN_PROGRESS', 'FOLLOWED_UP', 'CLOSED']).optional(),
  assignedToId: optId(),
  notes: optText(10000),
  restricted: z.boolean().optional(),
  /** Sent to the assignee with the assignment notification. */
  assignNote: optText(1000),
});

const STATUS_LABELS: Record<string, string> = { NEW: 'New', IN_PROGRESS: 'In progress', FOLLOWED_UP: 'Followed up', CLOSED: 'Closed' };

/** Roles that can work on requests, so can be assigned one. */
const ASSIGNABLE_ROLES = (Object.keys(PERMISSIONS) as Role[]).filter((r) => PERMISSIONS[r].requests?.includes('read'));

const INCLUDE = {
  branch: { select: { name: true } },
  assignedTo: { select: { id: true, name: true, role: true } },
  assignedBy: { select: { id: true, name: true } },
} as const;

/**
 * Management of requests. Administrators see incoming requests and assign them; pastors and leaders
 * see only what is assigned to them. Restricted requests are visible only to central administrators
 * and the assignee.
 */
@Controller('manage/requests')
@UseGuards(AuthGuard)
export class ManageSubmissionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  private visibleWhere(user: AuthUser) {
    return requestVisibilityWhere(user);
  }

  private present(s: Submission & Record<string, unknown>) {
    const { messageEnc, notesEnc, assignNoteEnc, ...rest } = s;
    return { ...rest, message: decryptOrNull(messageEnc), notes: decryptOrNull(notesEnc), assignNote: decryptOrNull(assignNoteEnc) };
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'requests', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 25);
    const and = this.visibleWhere(user);
    const type = str(query.type);
    if (type) and.push({ type });
    const status = str(query.status);
    if (status) and.push({ status });
    if (query.mine === 'true') and.push({ assignedToId: user.id });
    const where = { AND: and };
    const [items, total] = await Promise.all([
      this.prisma.submission.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: INCLUDE,
      }),
      this.prisma.submission.count({ where }),
    ]);
    // List view shows a short preview only.
    const preview = items.map((s) => {
      const p = this.present(s);
      return { ...p, message: p.message ? p.message.slice(0, 160) : null, notes: undefined, assignNote: undefined };
    });
    return { items: preview, total, page, pageSize, canAssign: canManageRequests(user) };
  }

  @Get('assignees')
  async assignees(@CurrentUser() user: AuthUser) {
    assertCan(user, 'requests', 'update');
    if (!canManageRequests(user)) throw new ForbiddenException('Only administrators assign requests');
    const users = await this.prisma.user.findMany({
      where: { active: true, role: { in: ASSIGNABLE_ROLES } },
      select: { id: true, name: true, role: true },
    });
    return sortByField(users, 'name', 'asc');
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'requests', 'read');
    const s = await this.prisma.submission.findFirst({
      where: { AND: [{ id }, ...this.visibleWhere(user)] },
      include: INCLUDE,
    });
    if (!s) throw new NotFoundException();
    // Reading a request's content is itself audited.
    await this.audit.log(user, 'view', 'Submission', id, { branchId: s.branchId, summary: `${s.type} request viewed` });
    return { ...this.present(s), canAssign: canManageRequests(user) };
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'requests', 'update');
    const input = updateSchema.parse(body);
    const s = await this.prisma.submission.findFirst({ where: { AND: [{ id }, ...this.visibleWhere(user)] } });
    if (!s) throw new NotFoundException();
    assertBranchAccess(user, s.branchId);
    const admin = canManageRequests(user);
    if (!admin && (input.assignedToId !== undefined || input.restricted !== undefined || input.assignNote !== undefined)) {
      throw new ForbiddenException('Only administrators can assign requests or change who can see them');
    }
    if (input.restricted === false && s.restricted && !RESTRICTED_DATA_ROLES.includes(user.role)) {
      throw new ForbiddenException('Only central administrators can lift a restriction');
    }
    if (input.assignedToId) {
      const assignee = await this.prisma.user.findFirst({ where: { id: input.assignedToId, active: true } });
      if (!assignee) throw new BadRequestException('Unknown user');
      if (!can(assignee, 'requests', 'read')) throw new BadRequestException('That person cannot work on requests');
      const next = { restricted: input.restricted ?? s.restricted, assignedToId: assignee.id };
      if (!canSeeRestricted({ ...user, id: assignee.id, role: assignee.role }, next)) {
        throw new BadRequestException('That person cannot be assigned to a restricted request');
      }
    }
    const reassigned = input.assignedToId !== undefined && input.assignedToId !== s.assignedToId;
    const updated = await this.prisma.submission.update({
      where: { id },
      data: {
        status: input.status,
        assignedToId: input.assignedToId === undefined ? undefined : input.assignedToId,
        restricted: input.restricted,
        notesEnc: input.notes === undefined ? undefined : input.notes ? encrypt(input.notes) : null,
        ...(reassigned
          ? input.assignedToId
            ? { assignedById: user.id, assignedAt: new Date(), assignNoteEnc: input.assignNote ? encrypt(input.assignNote) : null }
            : { assignedById: null, assignedAt: null, assignNoteEnc: null }
          : {}),
      },
      include: INCLUDE,
    });
    if (reassigned) await this.notifications.requestAssigned(user, updated, updated.assignedToId, s.assignedToId, input.assignNote);
    // The assignee reporting progress tells whoever assigned it.
    if (input.status && input.status !== s.status && !admin) {
      await this.notifications.requestUpdated(user, updated, updated.assignedById, STATUS_LABELS[input.status]);
    }
    const changed = Object.keys(input).filter((k) => k !== 'notes' || input.notes !== undefined);
    await this.audit.log(user, 'update', 'Submission', id, {
      branchId: s.branchId,
      summary: `Updated ${changed.join(', ')}`,
      changes: {
        ...(input.status ? { status: { from: s.status, to: input.status } } : {}),
        ...(input.restricted !== undefined ? { restricted: { from: s.restricted, to: input.restricted } } : {}),
        ...(input.assignedToId !== undefined ? { assignedToId: { from: s.assignedToId, to: input.assignedToId } } : {}),
      },
    });
    return { ...this.present(updated), canAssign: admin };
  }
}
