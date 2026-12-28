import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser, forgetSessionUser } from '../auth/auth.guard';
import { passwordSchema } from '../auth/passwords';
import { assertCan, AuthUser, BRANCH_SCOPED_ROLES } from '../auth/permissions';
import { matchesText, orderKeys, sortByKeys } from '../common/encrypted-query';
import { emailHash } from '../common/field-encryption';
import { pageParams, sortParam, str } from '../common/validation';
import { PrismaService } from '../prisma.service';

const roleEnum = z.enum(['SUPER_ADMIN', 'NATIONAL_ADMIN', 'BRANCH_ADMIN', 'PASTOR', 'CONTENT_EDITOR', 'ACCOUNTANT', 'VIEWER']);
const createSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  name: z.string().trim().min(1).max(120),
  role: roleEnum,
  password: passwordSchema,
  branchIds: z.array(z.string().max(40)).max(200).default([]),
});
const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  role: roleEnum.optional(),
  active: z.boolean().optional(),
  branchIds: z.array(z.string().max(40)).max(200).optional(),
  password: passwordSchema.optional(),
});

const select = {
  id: true, email: true, name: true, role: true, active: true, lastLoginAt: true, createdAt: true, lockedUntil: true,
  branches: { select: { branch: { select: { id: true, name: true } } } },
};

@Controller('manage/users')
@UseGuards(AuthGuard)
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Only super administrators can grant or manage the super administrator role. */
  private guardRole(actor: AuthUser, role: Role | undefined) {
    if (role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw new ForbiddenException('Only a super administrator can do that');
  }

  /**
   * Branch assignment only matters when the church runs more than one branch. With one (or none),
   * branch administrators and pastors work church-wide and no assignment is needed.
   */
  private async checkBranches(role: Role, branchIds: string[]) {
    if (branchIds.length > 0) {
      const found = await this.prisma.branch.count({ where: { id: { in: branchIds } } });
      if (found !== new Set(branchIds).size) throw new BadRequestException('Unknown branch');
    }
    if (BRANCH_SCOPED_ROLES.includes(role) && branchIds.length === 0 && (await this.prisma.branch.count()) > 1) {
      throw new BadRequestException('Assign at least one branch to branch administrators and pastors');
    }
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'users', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 50, 200);
    const q = str(query.q);
    // Names and emails are encrypted, so staff are searched and sorted here. There are only a few.
    const orderBy = sortParam(query, ['name', 'role', 'active', 'lastLoginAt', 'createdAt'], { name: 'asc' });
    const byName = orderKeys(orderBy)[0][0] === 'name';
    const all = await this.prisma.user.findMany({ orderBy: byName ? { id: 'asc' } : orderBy, select });
    const found = q ? all.filter((u) => matchesText(u, ['name', 'email'], q)) : all;
    const sorted = byName ? sortByKeys(found, orderKeys(orderBy)) : found;
    return { items: sorted.slice(skip, skip + take), total: found.length, page, pageSize };
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertCan(user, 'users', 'create');
    const input = createSchema.parse(body);
    this.guardRole(user, input.role);
    await this.checkBranches(input.role, input.branchIds);
    if (await this.prisma.user.findUnique({ where: { emailHash: emailHash(input.email) } })) throw new BadRequestException('A user with that email already exists');
    const created = await this.prisma.user.create({
      data: {
        email: input.email,
        name: input.name,
        role: input.role,
        passwordHash: await bcrypt.hash(input.password, 12),
        branches: { create: input.branchIds.map((branchId) => ({ branchId })) },
      },
      select,
    });
    await this.audit.log(user, 'create', 'User', created.id, { summary: `${created.email} (${created.role})` });
    return created;
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'users', 'update');
    const input = updateSchema.parse(body);
    const existing = await this.prisma.user.findUnique({ where: { id }, include: { branches: true } });
    if (!existing) throw new NotFoundException();
    this.guardRole(user, existing.role);
    this.guardRole(user, input.role);
    if (id === user.id && (input.active === false || (input.role && input.role !== existing.role))) {
      throw new BadRequestException('You cannot disable your own account or change your own role');
    }
    const role = input.role ?? existing.role;
    const branchIds = input.branchIds ?? existing.branches.map((b) => b.branchId);
    await this.checkBranches(role, branchIds);
    // Any change to access invalidates the user's existing sessions.
    const accessChanged = input.role !== undefined || input.active !== undefined || input.branchIds !== undefined || input.password !== undefined;
    const updated = await this.prisma.$transaction(async (tx) => {
      if (input.branchIds) {
        await tx.userBranch.deleteMany({ where: { userId: id } });
        await tx.userBranch.createMany({ data: input.branchIds.map((branchId) => ({ userId: id, branchId })) });
      }
      return tx.user.update({
        where: { id },
        data: {
          name: input.name,
          role: input.role,
          active: input.active,
          ...(input.password ? { passwordHash: await bcrypt.hash(input.password, 12), failedLogins: 0, lockedUntil: null } : {}),
          ...(accessChanged ? { tokenVersion: { increment: 1 } } : {}),
        },
        select,
      });
    });
    await this.audit.log(user, 'update', 'User', id, {
      summary: existing.email,
      changes: {
        ...(input.role && input.role !== existing.role ? { role: { from: existing.role, to: input.role } } : {}),
        ...(input.active !== undefined && input.active !== existing.active ? { active: { from: existing.active, to: input.active } } : {}),
        ...(input.branchIds ? { branches: { from: existing.branches.map((b) => b.branchId), to: input.branchIds } } : {}),
        ...(input.password ? { password: { from: '•••', to: 'reset' } } : {}),
      },
    });
    forgetSessionUser(id); // role, status or password changes apply on the user's next request
    return updated;
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'users', 'delete');
    if (id === user.id) throw new BadRequestException('You cannot delete your own account');
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException();
    await this.prisma.user.delete({ where: { id } });
    forgetSessionUser(id);
    await this.audit.log(user, 'delete', 'User', id, { summary: existing.email });
    return { ok: true };
  }
}
