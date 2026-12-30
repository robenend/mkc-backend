import { BadRequestException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser, can } from '../auth/permissions';
import { matchesText, sortByField } from '../common/encrypted-query';
import { str } from '../common/validation';
import { PrismaService } from '../prisma.service';
import { testMessage } from '../telegram/messages';
import { TelegramService } from '../telegram/telegram.service';

/** People-register helpers beyond the generic CRUD (registered before it). */
@Controller('manage/people')
@UseGuards(AuthGuard)
export class PeopleExtrasController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
    private readonly audit: AuditService,
  ) {}

  /** Name/phone search for adding someone to a class. Teachers may use it without full register access. */
  @Get('lookup')
  async lookup(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    if (!can(user, 'people', 'read') && !can(user, 'classes', 'update')) throw new ForbiddenException();
    const q = str(query.q);
    if (!q || q.length < 2) return [];
    const digits = q.replace(/\D/g, '');
    // Names and phones are encrypted, so they are matched here rather than in the database.
    const people = await this.prisma.person.findMany({
      where: { stage: { not: 'INACTIVE' } },
      select: { id: true, fullName: true, phone: true, telegramPhone: true, stage: true },
    });
    const found = people.filter(
      (p) => matchesText(p, ['fullName'], q) || (digits.length >= 4 && [p.phone, p.telegramPhone].some((n) => (n ?? '').replace(/\D/g, '').includes(digits.slice(-7)))),
    );
    return sortByField(found, 'fullName', 'asc').slice(0, 12);
  }

  /** A one-time Telegram link to send to this person. */
  @Post(':id/telegram-link')
  @HttpCode(200)
  async telegramLink(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'people', 'update');
    const p = await this.prisma.person.findUnique({ where: { id }, select: { id: true } });
    if (!p) throw new NotFoundException();
    return { url: await this.telegram.linkFor('person', id), enabled: this.telegram.enabled };
  }

  /** Sends a fixed test message to this person's Telegram, to check that delivery works. */
  @Post(':id/test-message')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async testMessage(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'people', 'update');
    const p = await this.prisma.person.findUnique({ where: { id }, select: { fullName: true, telegramChatId: true, language: true } });
    if (!p) throw new NotFoundException();
    if (!this.telegram.enabled) throw new BadRequestException('The church Telegram bot is not set up yet.');
    if (!p.telegramChatId) throw new BadRequestException('This person has not connected Telegram yet.');
    const sent = await this.telegram.sendLocalized([{ chatId: p.telegramChatId, language: p.language }], (ctx) => testMessage(ctx, user.name));
    if (!sent) throw new BadRequestException('Telegram did not deliver the message. Try again, or send this person a new Telegram link if they blocked the bot.');
    await this.audit.log(user, 'test-message', 'Person', id, { summary: p.fullName });
    return { ok: true };
  }
}
