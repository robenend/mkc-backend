import { BadRequestException, Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { AuditService, diffRecords } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertCan, AuthUser } from '../auth/permissions';
import { SETTING_KEYS, SettingKey } from './settings';
import { SettingsService } from './settings.service';

@Controller('manage/settings')
@UseGuards(AuthGuard)
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async get(@CurrentUser() user: AuthUser) {
    assertCan(user, 'settings', 'read');
    return this.settings.all();
  }

  @Put(':key')
  async put(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() body: unknown) {
    assertCan(user, 'settings', 'update');
    if (!SETTING_KEYS.includes(key as SettingKey)) throw new BadRequestException('Unknown setting');
    const { before, after } = await this.settings.set(key as SettingKey, body);
    await this.audit.log(user, 'update', 'Setting', key, {
      summary: `Settings: ${key}`,
      changes: diffRecords(before as Record<string, unknown> | null, after as Record<string, unknown>),
    });
    return after;
  }
}
