import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser, branchScopeWhere, can, canManageRequests, classScopeWhere, isBranchScoped, requestVisibilityWhere } from '../auth/permissions';
import { sumDonations } from '../common/encrypted-query';
import { withTotals } from '../giving/campaign-totals';
import { PrismaService } from '../prisma.service';

@Controller('manage/dashboard')
@UseGuards(AuthGuard)
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async get(@CurrentUser() user: AuthUser) {
    assertCan(user, 'dashboard', 'read');
    const now = new Date();
    const scope = branchScopeWhere(user);
    const ifCan = <T>(resource: Parameters<typeof can>[1], fn: () => Promise<T>) =>
      can(user, resource, 'read') ? fn() : Promise.resolve(null);
    const statusCounts = async (model: 'sermon' | 'event' | 'newsPost') => {
      const rows = await (this.prisma[model] as any).groupBy({ by: ['status'], where: scope, _count: { _all: true } });
      return Object.fromEntries(rows.map((r: any) => [r.status, r._count._all]));
    };
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400_000);

    const [sermons, events, news, staff, ministries, upcoming, campaigns, requests, donations, branches, users, recentActivity] = await Promise.all([
      ifCan('sermons', () => statusCounts('sermon')),
      ifCan('events', () => statusCounts('event')),
      ifCan('news', () => statusCounts('newsPost')),
      ifCan('staff', () => this.prisma.staffMember.count({ where: scope })),
      ifCan('ministries', () => this.prisma.ministry.count()),
      ifCan('events', () =>
        this.prisma.event.findMany({
          where: { ...scope, startsAt: { gte: now }, cancelled: false },
          orderBy: { startsAt: 'asc' },
          take: 5,
          select: { id: true, title: true, startsAt: true, status: true, branch: { select: { name: true } } },
        }),
      ),
      ifCan('campaigns', async () => {
        const list = await this.prisma.campaign.findMany({
          where: { ...scope, status: { in: ['PUBLISHED', 'SCHEDULED'] }, OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { id: true, title: true, goalAmount: true, currency: true, endsAt: true, showProgress: true },
        });
        return withTotals(this.prisma, list.map((c) => ({ ...c, showProgress: true })));
      }),
      ifCan('requests', async () => {
        const where = { AND: requestVisibilityWhere(user) };
        const [open, recent] = await Promise.all([
          this.prisma.submission.groupBy({ by: ['type'], where: { AND: [where, { status: { in: ['NEW', 'IN_PROGRESS'] } }] }, _count: { _all: true } }),
          this.prisma.submission.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: 5,
            select: { id: true, type: true, name: true, subject: true, status: true, restricted: true, createdAt: true },
          }),
        ]);
        return { open: Object.fromEntries(open.map((o) => [o.type, o._count._all])), recent };
      }),
      ifCan('donations', async () => {
        const [rows, pending] = await Promise.all([
          sumDonations(this.prisma, ['currency'], { ...scope, status: 'COMPLETED', completedAt: { gte: thirtyDaysAgo } }),
          this.prisma.donation.count({ where: { ...scope, status: 'PENDING' } }),
        ]);
        return { last30Days: rows, pending };
      }),
      this.prisma.branch.findMany({
        where: isBranchScoped(user) ? { id: { in: user.branchIds } } : {},
        orderBy: { name: 'asc' },
        select: {
          id: true, name: true, slug: true, enabled: true, updatedAt: true,
          _count: { select: { sermons: true, events: true, news: true, users: true } },
        },
      }),
      can(user, 'users', 'read') ? this.prisma.user.count({ where: { active: true } }) : Promise.resolve(null),
      can(user, 'audit', 'read')
        ? this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 8, include: { user: { select: { name: true } } } })
        : Promise.resolve(null),
    ]);

    const weekEnd = new Date(now.getTime() + 7 * 86400_000);
    const [classes, people, applications] = await Promise.all([
      // Sessions in the next 7 days: the user's own classes, or the whole church for administrators.
      ifCan('classes', async () => {
        const mine = canManageRequests(user) ? {} : { OR: [{ teacherId: user.id }, { assistantId: user.id }] };
        const [sessions, active] = await Promise.all([
          this.prisma.classSession.findMany({
            where: { startsAt: { gte: new Date(now.getTime() - 3 * 3600_000), lt: weekEnd }, status: { not: 'CANCELLED' }, class: { AND: [classScopeWhere(user) as object, mine, { status: 'ACTIVE' }] } },
            orderBy: { startsAt: 'asc' },
            take: 8,
            select: { id: true, startsAt: true, endsAt: true, status: true, location: true, class: { select: { id: true, name: true, location: true, teacher: { select: { name: true } }, course: { select: { ethiopianTime: true } }, _count: { select: { members: { where: { status: 'ENROLLED' } } } } } } },
          }),
          this.prisma.churchClass.count({ where: { AND: [classScopeWhere(user) as object, mine, { status: { in: ['ACTIVE', 'PLANNED'] } }] } }),
        ]);
        return { sessions, active };
      }),
      ifCan('people', async () => {
        const [byStage, newThisMonth] = await Promise.all([
          this.prisma.person.groupBy({ by: ['stage'], _count: { _all: true } }),
          this.prisma.person.count({ where: { createdAt: { gte: thirtyDaysAgo } } }),
        ]);
        return { byStage: Object.fromEntries(byStage.map((r) => [r.stage, r._count._all])), newThisMonth };
      }),
      ifCan('applications', async () => {
        const open = await this.prisma.application.groupBy({ by: ['type'], where: { status: { in: ['NEW', 'IN_REVIEW'] } }, _count: { _all: true } });
        return Object.fromEntries(open.map((o) => [o.type, o._count._all])) as Record<string, number>;
      }),
    ]);

    return { sermons, events, news, staff, ministries, upcoming, campaigns, requests, donations, branches, users, recentActivity, classes, people, applications };
  }
}
