import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { PRIVATE_SETTINGS, SETTING_KEYS, SETTINGS_SCHEMAS, SettingKey } from './settings';

@Injectable()
export class SettingsService {
  private cache: { at: number; value: Record<string, any> } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async all(): Promise<Record<SettingKey, any>> {
    if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache.value as Record<SettingKey, any>;
    const rows = await this.prisma.setting.findMany();
    const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const value = Object.fromEntries(
      SETTING_KEYS.map((key) => {
        // Fill defaults so the site always receives a complete shape.
        const parsed = SETTINGS_SCHEMAS[key].safeParse(stored[key] ?? {});
        return [key, parsed.success ? parsed.data : stored[key]];
      }),
    ) as Record<SettingKey, any>;
    this.cache = { at: Date.now(), value };
    return value;
  }

  async publicSettings() {
    const all = await this.all();
    return Object.fromEntries(Object.entries(all).filter(([k]) => !PRIVATE_SETTINGS.includes(k as SettingKey)));
  }

  async set(key: SettingKey, input: unknown) {
    const value = SETTINGS_SCHEMAS[key].parse(input);
    const before = (await this.prisma.setting.findUnique({ where: { key } }))?.value ?? null;
    await this.prisma.setting.upsert({
      where: { key },
      create: { key, value: value as Prisma.InputJsonValue },
      update: { value: value as Prisma.InputJsonValue },
    });
    this.cache = null;
    return { before, after: value };
  }
}
