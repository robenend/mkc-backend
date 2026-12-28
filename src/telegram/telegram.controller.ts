import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { timingSafeEqual } from 'node:crypto';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { AuthUser } from '../auth/permissions';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { TelegramService } from './telegram.service';

/** Updates pushed by Telegram when a webhook is configured. The secret in the path proves the sender. */
@Controller('telegram')
@SkipThrottle()
export class TelegramWebhookController {
  constructor(private readonly telegram: TelegramService) {}

  @Post('webhook/:secret')
  @HttpCode(200)
  async webhook(@Param('secret') secret: string, @Body() body: any) {
    const expected = Buffer.from(config.telegram.webhookSecret);
    const given = Buffer.from(secret);
    if (!expected.length || expected.length !== given.length || !timingSafeEqual(expected, given)) throw new ForbiddenException();
    await this.telegram.handleUpdate(body);
    return { ok: true };
  }
}

/** A staff member connecting their own account to the bot. */
@Controller('manage/telegram')
@UseGuards(AuthGuard)
export class TelegramAccountController {
  constructor(
    private readonly telegram: TelegramService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  async status(@CurrentUser() user: AuthUser) {
    const row = await this.prisma.user.findUnique({ where: { id: user.id }, select: { telegramChatId: true, language: true } });
    return { enabled: this.telegram.enabled, connected: !!row?.telegramChatId, language: row?.language ?? null };
  }

  @Post('link')
  @HttpCode(200)
  async link(@CurrentUser() user: AuthUser) {
    return { url: await this.telegram.linkFor('user', user.id), enabled: this.telegram.enabled };
  }

  @Delete()
  async disconnect(@CurrentUser() user: AuthUser) {
    await this.prisma.user.update({ where: { id: user.id }, data: { telegramChatId: null, telegramLinkCode: null } });
    return { ok: true };
  }
}
