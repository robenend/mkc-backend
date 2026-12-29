import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { LANGUAGE_CODES } from '../settings/settings';
import { applyTexts, collectRecords, StoredTexts } from './texts';

export type Lang = (typeof LANGUAGE_CODES)[number];
export const isLang = (v: unknown): v is Lang => LANGUAGE_CODES.includes(v as Lang);

/** Shows website content in the visitor's language. Only checked translations are used; the rest stays as written. */
@Injectable()
export class TranslationService {
  constructor(private readonly prisma: PrismaService) {}

  /** Translates query results in place, e.g. `localize(lang, { Sermon: [sermon, ...more] })`. */
  async localize(lang: unknown, groups: Record<string, unknown>): Promise<void> {
    if (!isLang(lang)) return;
    const records = new Map<Record<string, any>, string>();
    for (const [entity, value] of Object.entries(groups)) collectRecords(entity, value, records);
    if (!records.size) return;
    const ids = new Map<string, Set<string>>();
    for (const [row, entity] of records) ids.set(entity, (ids.get(entity) ?? new Set()).add(row.id));
    const found = await this.prisma.translation.findMany({
      where: { lang, checked: true, OR: [...ids].map(([entity, set]) => ({ entity, entityId: { in: [...set] } })) },
      select: { entity: true, entityId: true, fields: true, source: true },
    });
    const byKey = new Map(found.map((t) => [`${t.entity}:${t.entityId}`, t as unknown as StoredTexts]));
    for (const [row, entity] of records) {
      const stored = byKey.get(`${entity}:${row.id}`);
      if (stored?.fields) applyTexts(entity, row, stored);
    }
  }

  /** Ids of records whose checked translation contains `q`. The texts are encrypted, so they are searched here. */
  async idsMatching(lang: unknown, entity: string, q: string, paths: readonly string[]): Promise<string[]> {
    if (!isLang(lang)) return [];
    const needle = q.toLowerCase();
    const rows = await this.prisma.translation.findMany({ where: { lang, checked: true, entity }, select: { entityId: true, fields: true } });
    return rows
      .filter((r) => paths.some((p) => (r.fields as Record<string, string> | null)?.[p]?.toLowerCase().includes(needle)))
      .map((r) => r.entityId);
  }

  /** A translated copy of the public settings. */
  async localizeSettings<T extends Record<string, any>>(lang: unknown, settings: T): Promise<T> {
    if (!isLang(lang)) return settings;
    const found = await this.prisma.translation.findMany({ where: { lang, checked: true, entity: 'Setting' }, select: { entityId: true, fields: true, source: true } });
    if (!found.length) return settings;
    const copy = structuredClone(settings);
    for (const t of found) if (copy[t.entityId] && t.fields) applyTexts(`Setting:${t.entityId}`, copy[t.entityId], t as unknown as StoredTexts);
    return copy;
  }
}
