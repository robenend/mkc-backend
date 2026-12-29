import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Type,
  UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z, ZodObject, ZodRawShape } from 'zod';
import { AuditService, diffRecords } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertBranchAccess, assertCan, AuthUser, branchScopeWhere, can, isBranchScoped, Resource } from '../auth/permissions';
import { inIdOrder, matchesText, orderKeys, selectPaths, sortByKeys } from '../common/encrypted-query';
import { isEncryptedPath } from '../common/field-encryption';
import { uniqueSlug } from '../common/slug';
import { pageParams, sortParam, str } from '../common/validation';
import { NotificationService, ReviewTarget } from '../notifications/notifications.service';
import { PrismaService } from '../prisma.service';

export interface ResourceConfig {
  /** URL segment under /manage. */
  path: string;
  /** Permission key. */
  resource: Resource;
  /** Prisma delegate name, e.g. "sermon". */
  model: string;
  /** Name used in audit records. */
  entity: string;
  schema: ZodObject<ZodRawShape>;
  /** Field the slug is generated from. */
  slugFrom?: string;
  /**
   * How the record relates to branches:
   * - "field": has a branchId; branch-scoped users only see/manage their branches' records.
   * - "self": the record is a branch.
   * - "none": church-wide only.
   */
  branchScope: 'field' | 'self' | 'none';
  /** Publishing control: a ContentStatus `status` field, a boolean `published` field, or none. */
  publishing: 'status' | 'boolean' | 'none';
  searchFields: string[];
  /** Fields that may be filtered by an exact, allowed value from the query string, e.g. ?stage=MEMBER. */
  filters?: Record<string, readonly string[]>;
  orderBy: object | object[];
  /** Fields the list may be sorted by (`?sort=`); dotted names sort by a related record. */
  sortable?: readonly string[];
  include?: object;
  /** Turn validated input into Prisma data (e.g. relation ids → connect/set). */
  toData?: (input: Record<string, any>, mode: 'create' | 'update') => Record<string, any>;
  /** Extra validation after parsing. */
  check?: (input: Record<string, any>) => void;
  /** Validation that needs the database (e.g. duplicates). `id` is the record being updated. */
  checkAsync?: (input: Record<string, any>, ctx: { prisma: PrismaService; id?: string }) => Promise<void>;
}

const PUBLISHED_STATES = ['PUBLISHED', 'SCHEDULED', 'ARCHIVED'];

const reviewSchema = z.object({
  decision: z.enum(['approve', 'return']),
  /** Shown to the person who submitted it (mostly used when sending back). */
  note: z.string().trim().max(1000).optional(),
});

/** Whether a record is on the website (or about to be), so only people with publishing rights may change it. */
export function needsPublish(cfg: ResourceConfig, record: Record<string, any> | null | undefined): boolean {
  if (!record) return false;
  if (cfg.publishing === 'status') return PUBLISHED_STATES.includes(record.status);
  if (cfg.publishing === 'boolean') return record.published === true;
  if (cfg.branchScope === 'self') return record.enabled === false; // disabling a branch
  return false;
}

/**
 * Builds a CRUD controller at /manage/<path> that enforces role permissions, branch scope,
 * the draft → review → publish workflow, unique slugs, and audit logging.
 */
export function createResourceController(cfg: ResourceConfig): Type<unknown> {
  const updateSchema = cfg.schema.partial();

  @Controller(`manage/${cfg.path}`)
  @UseGuards(AuthGuard)
  class ResourceController {
    constructor(
      readonly prisma: PrismaService,
      readonly audit: AuditService,
      readonly notifications: NotificationService,
    ) {}

    target(record: Record<string, any>): ReviewTarget {
      return { resource: cfg.resource, entity: cfg.entity, path: cfg.path, record: record as ReviewTarget['record'] };
    }

    /** Notifications for status changes in the draft → review → publish workflow. */
    async afterStatusChange(user: AuthUser, before: string | null, record: Record<string, any>) {
      if (cfg.publishing !== 'status' || before === record.status) return;
      if (record.status === 'IN_REVIEW') await this.notifications.reviewRequested(user, this.target(record));
      else if (before === 'IN_REVIEW' && (record.status === 'PUBLISHED' || record.status === 'SCHEDULED')) {
        await this.notifications.reviewed(user, this.target(record), 'approved');
      } else if (before === 'IN_REVIEW' && record.status === 'DRAFT' && can(user, cfg.resource, 'publish')) {
        await this.notifications.reviewed(user, this.target(record), 'returned');
      }
    }

    get delegate(): any {
      return (this.prisma as any)[cfg.model];
    }

    scope(user: AuthUser): Record<string, unknown> {
      if (cfg.branchScope === 'field') return branchScopeWhere(user);
      if (cfg.branchScope === 'self') return isBranchScoped(user) ? { id: { in: user.branchIds } } : {};
      return {};
    }

    branchOf(record: Record<string, any>): string | null {
      if (cfg.branchScope === 'self') return record.id ?? null;
      return record.branchId ?? null;
    }

    assertWriteScope(user: AuthUser, record: Record<string, any>) {
      if (cfg.branchScope === 'none') return;
      assertBranchAccess(user, this.branchOf(record));
    }

    @Get()
    async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
      assertCan(user, cfg.resource, 'read');
      const { page, pageSize, skip, take } = pageParams(query, 25, 200);
      const and: object[] = [this.scope(user)];
      const q = str(query.q);
      const searchHere = !!q && cfg.searchFields.some((f) => isEncryptedPath(cfg.entity, f));
      if (q && !searchHere) and.push({ OR: cfg.searchFields.map((f) => ({ [f]: { contains: q, mode: 'insensitive' } })) });
      const status = str(query.status);
      if (status && cfg.publishing === 'status') and.push({ status });
      for (const [f, allowed] of Object.entries(cfg.filters ?? {})) {
        const v = str(query[f]);
        if (v && allowed.includes(v)) and.push({ [f]: v });
      }
      const branchId = str(query.branchId);
      if (branchId && cfg.branchScope === 'field') and.push({ branchId: branchId === 'central' ? null : branchId });
      const where = { AND: and };
      const orderBy = sortParam(query, cfg.sortable ?? [], cfg.orderBy);
      const keys = orderKeys(orderBy);
      const sortHere = keys.some(([path]) => isEncryptedPath(cfg.entity, path));
      if (searchHere || sortHere) {
        // The database cannot search or sort encrypted fields: do that here, then load the one page.
        let rows: Record<string, any>[] = await this.delegate.findMany({
          where, orderBy: sortHere ? { id: 'asc' } : orderBy, select: selectPaths(['id', ...(searchHere ? cfg.searchFields : []), ...(sortHere ? keys.map(([path]) => path) : [])]),
        });
        if (searchHere) rows = rows.filter((r) => matchesText(r, cfg.searchFields, q!));
        if (sortHere) rows = sortByKeys(rows, keys);
        const items = await inIdOrder(rows.slice(skip, skip + take).map((r) => r.id), (w) => this.delegate.findMany({ where: w, include: cfg.include }));
        return { items, total: rows.length, page, pageSize };
      }
      const [items, total] = await Promise.all([
        this.delegate.findMany({ where, orderBy, include: cfg.include, skip, take }),
        this.delegate.count({ where }),
      ]);
      return { items, total, page, pageSize };
    }

    @Get(':id')
    async get(@CurrentUser() user: AuthUser, @Param('id') id: string) {
      assertCan(user, cfg.resource, 'read');
      const item = await this.delegate.findFirst({ where: { AND: [{ id }, this.scope(user)] }, include: cfg.include });
      if (!item) throw new NotFoundException();
      return item;
    }

    @Post()
    async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
      assertCan(user, cfg.resource, 'create');
      const input = cfg.schema.parse(body) as Record<string, any>;
      cfg.check?.(input);
      await cfg.checkAsync?.(input, { prisma: this.prisma });
      this.assertWriteScope(user, input);
      if (needsPublish(cfg, input)) assertCan(user, cfg.resource, 'publish');
      const data = cfg.toData ? cfg.toData({ ...input }, 'create') : { ...input };
      if (cfg.slugFrom) data.slug = await uniqueSlug(this.delegate, input.slug || input[cfg.slugFrom]);
      const created = await this.delegate.create({ data, include: cfg.include });
      await this.audit.log(user, 'create', cfg.entity, created.id, {
        branchId: this.branchOf(created),
        summary: created.title ?? created.name,
        changes: diffRecords(null, input),
      });
      await this.afterStatusChange(user, null, created);
      return created;
    }

    @Patch(':id')
    async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
      assertCan(user, cfg.resource, 'update');
      const existing = await this.delegate.findFirst({ where: { AND: [{ id }, this.scope(user)] } });
      if (!existing) throw new NotFoundException();
      const input = updateSchema.parse(body) as Record<string, any>;
      const merged = { ...existing, ...input };
      cfg.check?.(merged);
      if (cfg.checkAsync) await cfg.checkAsync(input, { prisma: this.prisma, id });
      this.assertWriteScope(user, existing);
      this.assertWriteScope(user, merged); // cannot move a record to another branch / to central
      if (needsPublish(cfg, existing) || needsPublish(cfg, merged)) {
        if (!can(user, cfg.resource, 'publish')) {
          throw new ForbiddenException('Published content can only be changed by someone with publishing rights. Submit it for review instead.');
        }
      }
      if (cfg.branchScope === 'self' && input.slug && input.slug !== existing.slug && isBranchScoped(user)) {
        throw new ForbiddenException('Only central administrators can change a branch address');
      }
      const data = cfg.toData ? cfg.toData({ ...input }, 'update') : { ...input };
      if (cfg.slugFrom) {
        // A blank slug keeps the current one; a changed slug is made unique.
        if (input.slug && input.slug !== existing.slug) data.slug = await uniqueSlug(this.delegate, input.slug, id);
        else delete data.slug;
      }
      const updated = await this.delegate.update({ where: { id }, data, include: cfg.include });
      await this.audit.log(user, 'update', cfg.entity, id, {
        branchId: this.branchOf(updated),
        summary: updated.title ?? updated.name,
        changes: diffRecords(existing, { ...existing, ...input }),
      });
      await this.afterStatusChange(user, existing.status ?? null, updated);
      return updated;
    }

    /** Approve (publish) or send back content that is waiting for review. */
    @Post(':id/review')
    @HttpCode(200)
    async review(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
      if (cfg.publishing !== 'status') throw new NotFoundException();
      assertCan(user, cfg.resource, 'publish');
      const { decision, note } = reviewSchema.parse(body);
      const existing = await this.delegate.findFirst({ where: { AND: [{ id }, this.scope(user)] } });
      if (!existing) throw new NotFoundException();
      this.assertWriteScope(user, existing);
      if (existing.status !== 'IN_REVIEW') throw new BadRequestException('This item is no longer waiting for review.');
      const approve = decision === 'approve';
      // A future publish date keeps it scheduled; otherwise it goes live now.
      const status = approve ? (existing.publishAt && existing.publishAt > new Date() ? 'SCHEDULED' : 'PUBLISHED') : 'DRAFT';
      const updated = await this.delegate.update({ where: { id }, data: { status }, include: cfg.include });
      await this.audit.log(user, approve ? 'approve' : 'return', cfg.entity, id, {
        branchId: this.branchOf(updated),
        summary: updated.title ?? updated.name,
        changes: { status: { from: existing.status, to: status }, ...(note ? { note: { from: null, to: note } } : {}) },
      });
      await this.notifications.reviewed(user, this.target(updated), approve ? 'approved' : 'returned', note);
      return updated;
    }

    @Delete(':id')
    async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
      assertCan(user, cfg.resource, 'delete');
      const existing = await this.delegate.findFirst({ where: { AND: [{ id }, this.scope(user)] } });
      if (!existing) throw new NotFoundException();
      this.assertWriteScope(user, existing);
      try {
        await this.delegate.delete({ where: { id } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
          throw new BadRequestException('This record is still in use. Archive or disable it instead.');
        }
        throw e;
      }
      const own = { where: { entity: cfg.entity, entityId: id } };
      await Promise.all([this.prisma.translation.deleteMany(own), this.prisma.contentLanguage.deleteMany(own)]);
      await this.audit.log(user, 'delete', cfg.entity, id, {
        branchId: this.branchOf(existing),
        summary: existing.title ?? existing.name,
      });
      return { ok: true };
    }
  }

  Object.defineProperty(ResourceController, 'name', { value: `${cfg.entity}ResourceController` });
  return ResourceController;
}

export { z };
