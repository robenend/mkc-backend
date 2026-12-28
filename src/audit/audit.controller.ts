import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser } from '../auth/permissions';
import { pageParams, str } from '../common/validation';
import { PrismaService } from '../prisma.service';

@Controller('manage/audit')
@UseGuards(AuthGuard)
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'audit', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 50, 200);
    const and: object[] = [];
    if (str(query.entity)) and.push({ entity: str(query.entity) });
    if (str(query.entityId)) and.push({ entityId: str(query.entityId) });
    if (str(query.userId)) and.push({ userId: str(query.userId) });
    const where = { AND: and };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { user: { select: { name: true, email: true } } } }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }

  @Get('logins')
  async logins(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'audit', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 50, 200);
    const where = query.failed === 'true' ? { success: false } : {};
    const [items, total] = await Promise.all([
      this.prisma.loginEvent.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      this.prisma.loginEvent.count({ where }),
    ]);
    return { items, total, page, pageSize };
  }
}
