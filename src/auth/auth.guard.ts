import { CanActivate, createParamDecorator, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { PrismaService } from '../prisma.service';
import { AuthUser } from './permissions';

export const SESSION_COOKIE = 'church_session';

export interface SessionPayload {
  sub: string;
  tv: number;
}

/** Verifies the session cookie and loads the current user (with branch assignments) onto the request. */
/**
 * Signed-in users are looked up on every request. A short memory cache saves one database round trip
 * per request (slow when the database is far away). Anything that changes a user's access calls
 * forgetSessionUser(), so role changes, deactivation and password changes still apply immediately.
 */
const SESSION_TTL_MS = 15_000;
type SessionUser = { id: string; email: string; name: string; role: AuthUser['role']; active: boolean; tokenVersion: number; branchIds: string[] };
const sessionUsers = new Map<string, { at: number; user: SessionUser }>();

/** Seeds the cache right after sign-in, so the first page after it needs no user lookup. */
export function rememberSessionUser(user: SessionUser) {
  if (sessionUsers.size > 1000) sessionUsers.clear();
  sessionUsers.set(user.id, { at: Date.now(), user });
}

export function forgetSessionUser(id?: string) {
  if (id) sessionUsers.delete(id);
  else sessionUsers.clear();
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) throw new UnauthorizedException('Please sign in');
    let payload: SessionPayload;
    try {
      payload = await this.jwt.verifyAsync<SessionPayload>(token);
    } catch {
      throw new UnauthorizedException('Your session has expired. Please sign in again.');
    }
    const user = await this.loadUser(payload.sub);
    if (!user || !user.active || user.tokenVersion !== payload.tv) {
      forgetSessionUser(payload.sub);
      throw new UnauthorizedException('Your session is no longer valid. Please sign in again.');
    }
    req.user = { id: user.id, email: user.email, name: user.name, role: user.role, branchIds: user.branchIds };
    return true;
  }

  private async loadUser(id: string): Promise<SessionUser | null> {
    const hit = sessionUsers.get(id);
    if (hit && Date.now() - hit.at < SESSION_TTL_MS) return hit.user;
    const row = await this.prisma.user.findUnique({ where: { id }, include: { branches: { select: { branchId: true } } } });
    if (!row) return null;
    const user: SessionUser = {
      id: row.id, email: row.email, name: row.name, role: row.role, active: row.active, tokenVersion: row.tokenVersion,
      branchIds: row.branches.map((b) => b.branchId),
    };
    if (sessionUsers.size > 1000) sessionUsers.clear();
    sessionUsers.set(id, { at: Date.now(), user });
    return user;
  }
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});
