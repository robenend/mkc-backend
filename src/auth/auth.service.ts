import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { emailHash } from '../common/field-encryption';
import { PrismaService } from '../prisma.service';
import { forgetSessionUser, SessionPayload } from './auth.guard';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 12);

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async login(emailInput: string, password: string, meta: { ip?: string; userAgent?: string }) {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { emailHash: emailHash(email) }, include: { branches: { select: { branchId: true } } } });
    const record = (success: boolean) =>
      this.prisma.loginEvent.create({
        data: { email, success, userId: user?.id, ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300) },
      });

    if (!user) {
      await bcrypt.compare(password, DUMMY_HASH);
      await record(false);
      throw new UnauthorizedException('Incorrect email or password');
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await record(false);
      throw new UnauthorizedException('Too many failed attempts. Try again in a few minutes.');
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok || !user.active) {
      const failed = user.failedLogins + 1;
      // Both writes at once: each database round trip is slow when the database is far away.
      await Promise.all([
        this.prisma.user.update({
          where: { id: user.id },
          data: {
            failedLogins: failed >= MAX_FAILED ? 0 : failed,
            lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null,
          },
        }),
        record(false),
      ]);
      throw new UnauthorizedException(user.active ? 'Incorrect email or password' : 'This account is disabled');
    }
    await Promise.all([
      this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } }),
      record(true),
    ]);
    const payload: SessionPayload = { sub: user.id, tv: user.tokenVersion };
    return { token: await this.jwt.signAsync(payload), user };
  }

  async changePassword(userId: string, current: string, next: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new UnauthorizedException('Current password is incorrect');
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(next, 12), tokenVersion: { increment: 1 } },
    });
    forgetSessionUser(userId); // other sessions are signed out straight away
    return this.jwt.signAsync({ sub: updated.id, tv: updated.tokenVersion } satisfies SessionPayload);
  }
}
