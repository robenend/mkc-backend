import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { LANGUAGE_CODES } from '../settings/settings';
import { AuthGuard, CurrentUser, rememberSessionUser, SESSION_COOKIE } from './auth.guard';
import { AuthService } from './auth.service';
import { passwordSchema } from './passwords';
import { AuthUser, isBranchScoped, permissionSummary } from './permissions';

const cookieOptions = (): CookieOptions => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: 'lax',
  path: '/',
  maxAge: config.sessionHours * 3600_000,
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { email, password } = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }).parse(body);
    const { token, user: row } = await this.auth.login(email, password, { ip: req.ip, userAgent: req.header('user-agent') });
    res.cookie(SESSION_COOKIE, token, cookieOptions());
    const branchIds = row.branches.map((b) => b.branchId);
    rememberSessionUser({ id: row.id, email: row.email, name: row.name, role: row.role, active: row.active, tokenVersion: row.tokenVersion, branchIds });
    // Same shape as GET /auth/me, so the client can skip that extra round trip after signing in.
    return this.me({ id: row.id, email: row.email, name: row.name, role: row.role, branchIds });
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
    return { ok: true };
  }

  @Get('me')
  @UseGuards(AuthGuard)
  me(@CurrentUser() user: AuthUser) {
    return {
      ...user,
      branchScoped: isBranchScoped(user),
      permissions: permissionSummary(user.role),
    };
  }

  /** The signed-in user's language, also used for their Telegram messages. Null = church default. */
  @Post('language')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async setLanguage(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { language } = z.object({ language: z.enum(LANGUAGE_CODES).nullable() }).parse(body);
    await this.prisma.user.update({ where: { id: user.id }, data: { language } });
    return { language };
  }

  @Post('password')
  @HttpCode(200)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async changePassword(@CurrentUser() user: AuthUser, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const { currentPassword, newPassword } = z
      .object({ currentPassword: z.string().min(1), newPassword: passwordSchema })
      .parse(body);
    const token = await this.auth.changePassword(user.id, currentPassword, newPassword);
    await this.audit.log(user, 'password.change', 'User', user.id);
    res.cookie(SESSION_COOKIE, token, cookieOptions());
    return { ok: true };
  }
}
