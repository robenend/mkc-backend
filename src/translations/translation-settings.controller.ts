import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { AuthUser } from '../auth/permissions';
import { SERVICE_IDS, serviceInput, TranslatorService } from './translators';

/** Settings → Translation: the service behind the Translate button and its key. Super administrators only. */
@Controller('manage/translation-services')
@UseGuards(AuthGuard)
export class TranslationSettingsController {
  constructor(
    private readonly translator: TranslatorService,
    private readonly audit: AuditService,
  ) {}

  private assertAllowed(user: AuthUser) {
    if (user.role !== 'SUPER_ADMIN') throw new ForbiddenException('Only a super administrator can change the translation service.');
  }

  @Get()
  async get(@CurrentUser() user: AuthUser) {
    this.assertAllowed(user);
    return this.translator.settings();
  }

  @Put()
  async save(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    this.assertAllowed(user);
    const input = serviceInput.parse(body);
    await this.translator.save(input);
    // Which service, and whether its key changed; never the key.
    await this.audit.log(user, 'update', 'Setting', 'translation-services', { summary: `Translation service: ${input.provider}${input.key ? ' (new key)' : ''}` });
    return this.translator.settings();
  }

  @Post('test')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async test(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    this.assertAllowed(user);
    return this.translator.test(serviceInput.parse(body));
  }

  @Delete(':id/key')
  async removeKey(@CurrentUser() user: AuthUser, @Param('id') idParam: string) {
    this.assertAllowed(user);
    const id = z.enum(SERVICE_IDS).parse(idParam);
    await this.translator.removeKey(id);
    await this.audit.log(user, 'update', 'Setting', 'translation-services', { summary: `Translation service: ${id} key removed` });
    return this.translator.settings();
  }
}
