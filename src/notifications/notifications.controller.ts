import { Controller, Get, HttpCode, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { AuthUser, branchScopeWhere, can } from '../auth/permissions';
import { RESOURCES } from '../content/resources';
import { pageParams } from '../common/validation';
import { PrismaService } from '../prisma.service';
import { ENTITY_LABELS, NotificationService } from './notifications.service';

const ACTOR = { select: { id: true, name: true } } as const;

/** Content types that go through draft → review → publish. */
const REVIEWABLE = RESOURCES.filter((r) => r.publishing === 'status');

@Controller('manage')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  /** Small payload for the header bell, polled while the management area is open. */
  @Get('notifications/summary')
  async summary(@CurrentUser() user: AuthUser) {
    const [unread, latest, pendingReview] = await Promise.all([
      this.prisma.notification.count({ where: { userId: user.id, readAt: null } }),
      this.prisma.notification.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { actor: ACTOR },
      }),
      this.pendingCount(user),
    ]);
    return { unread, latest, pendingReview, canReview: REVIEWABLE.some((r) => can(user, r.resource, 'publish')) };
  }

  @Get('notifications')
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageParams(query, 20, 100);
    const where = { userId: user.id, ...(query.unread === 'true' ? { readAt: null } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { actor: ACTOR } }),
      this.prisma.notification.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  async readAll(@CurrentUser() user: AuthUser) {
    const { count } = await this.prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true, count };
  }

  @Post('notifications/:id/read')
  @HttpCode(200)
  async read(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    const { count } = await this.prisma.notification.updateMany({ where: { id, userId: user.id, readAt: null }, data: { readAt: new Date() } });
    if (count === 0 && !(await this.prisma.notification.count({ where: { id, userId: user.id } }))) throw new NotFoundException();
    return { ok: true };
  }

  /**
   * Content waiting for approval. Reviewers see everything they can publish; everyone else sees
   * what they submitted themselves.
   */
  @Get('approvals')
  async approvals(@CurrentUser() user: AuthUser) {
    const groups = await Promise.all(
      REVIEWABLE.filter((r) => can(user, r.resource, 'read')).map(async (cfg) => {
        const reviewer = can(user, cfg.resource, 'publish');
        const titleField = cfg.model === 'ministry' ? 'name' : 'title';
        const rows: any[] = await (this.prisma as any)[cfg.model].findMany({
          where: { AND: [{ status: 'IN_REVIEW' }, cfg.branchScope === 'field' ? branchScopeWhere(user) : {}] },
          orderBy: { updatedAt: 'asc' },
          take: 100,
          select: { id: true, [titleField]: true, updatedAt: true, publishAt: true },
        });
        const who = await this.notifications.submitters(cfg.entity, rows.map((r) => r.id));
        return rows
          .map((r) => {
            const s = who.get(r.id);
            return {
              id: r.id,
              title: r[titleField] ?? 'Untitled',
              path: cfg.path,
              entity: cfg.entity,
              kind: ENTITY_LABELS[cfg.entity] ?? cfg.entity,
              publishAt: r.publishAt,
              submittedBy: s?.name ?? null,
              submittedAt: s?.at ?? r.updatedAt,
              mine: s?.actorId === user.id,
              canReview: reviewer,
            };
          })
          .filter((i) => reviewer || i.mine);
      }),
    );
    const items = groups.flat().sort((a, b) => +new Date(a.submittedAt) - +new Date(b.submittedAt));
    return { items, canReview: REVIEWABLE.some((r) => can(user, r.resource, 'publish')) };
  }

  private async pendingCount(user: AuthUser) {
    const counts = await Promise.all(
      REVIEWABLE.filter((r) => can(user, r.resource, 'publish')).map((cfg) =>
        (this.prisma as any)[cfg.model].count({
          where: { AND: [{ status: 'IN_REVIEW' }, cfg.branchScope === 'field' ? branchScopeWhere(user) : {}] },
        }) as Promise<number>,
      ),
    );
    return counts.reduce((a, b) => a + b, 0);
  }
}
