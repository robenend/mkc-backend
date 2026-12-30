import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, HttpCode, Param, Post, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { Action, assertBranchAccess, assertCan, AuthUser, branchScopeWhere, can, isBranchScoped, Resource } from '../auth/permissions';
import { needsPublish } from '../content/resource.controller';
import { RESOURCES } from '../content/resources';
import { PrismaService } from '../prisma.service';
import { SETTING_KEYS, SettingKey } from '../settings/settings';
import { studyScope } from '../study/study.controller';
import { studyTexts } from '../study/study.service';
import { SettingsService } from '../settings/settings.service';
import { leaves, mergeTexts, outdated, StoredTexts, TEXTS } from './texts';
import { isLang, Lang } from './translations.service';
import { BY_HAND, MAX_TEXT, TranslatorService } from './translators';

const saveSchema = z.object({
  texts: z.record(z.string().max(120), z.string().max(200_000)),
  /** Someone has read it against the original: show it on the website. */
  checked: z.boolean(),
});

const NAMES: Record<Lang, string> = { en: 'English', am: 'Amharic', om: 'Afaan Oromoo' };

/** A record or settings group being translated, after permission checks. */
interface Target { entity: string; entityId: string; texts: string; record: Record<string, any>; resource: Resource; live: boolean; branchId: string | null; name: string }

/** Translations of website content: /manage/translations/<resource path or "settings">/<id or settings group>. */
@Controller('manage/translations/:path/:id')
@UseGuards(AuthGuard)
export class TranslationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly translator: TranslatorService,
  ) {}

  private async target(user: AuthUser, path: string, id: string, action: Action): Promise<Target> {
    if (path === 'settings') {
      assertCan(user, 'settings', action);
      const texts = `Setting:${id}`;
      if (!SETTING_KEYS.includes(id as SettingKey) || !TEXTS[texts]) throw new NotFoundException();
      const record = (await this.settings.all())[id as SettingKey];
      return { entity: 'Setting', entityId: id, texts, record, resource: 'settings', live: false, branchId: null, name: id };
    }
    if (path === 'study') {
      assertCan(user, 'classes', action);
      const c = await this.prisma.studyClass.findFirst({
        where: { AND: [{ id }, studyScope(user)] },
        include: { weeks: { orderBy: { position: 'asc' }, include: { items: { orderBy: { position: 'asc' } } } } },
      });
      if (!c) throw new NotFoundException();
      // Leaders run their own classes, so they also decide when a translation is shown.
      return { entity: 'StudyClass', entityId: id, texts: 'StudyClass', record: studyTexts(c), resource: 'classes', live: false, branchId: null, name: c.title };
    }
    const cfg = RESOURCES.find((r) => r.path === path);
    if (!cfg || !TEXTS[cfg.entity]) throw new NotFoundException();
    assertCan(user, cfg.resource, action);
    const scope = cfg.branchScope === 'field' ? branchScopeWhere(user) : cfg.branchScope === 'self' && isBranchScoped(user) ? { id: { in: user.branchIds } } : {};
    const record = await (this.prisma as any)[cfg.model].findFirst({ where: { AND: [{ id }, scope] } });
    if (!record) throw new NotFoundException();
    const branchId: string | null = cfg.branchScope === 'self' ? record.id : cfg.branchScope === 'field' ? record.branchId ?? null : null;
    if (action !== 'read' && cfg.branchScope !== 'none') assertBranchAccess(user, branchId);
    return { entity: cfg.entity, entityId: id, texts: cfg.entity, record, resource: cfg.resource, live: needsPublish(cfg, record), branchId, name: record.title ?? record.name };
  }

  /** The same rule as the original: only people with publishing rights change what the website shows. */
  private assertMayShow(user: AuthUser, target: Target) {
    if (target.live && !can(user, target.resource, 'publish')) {
      throw new ForbiddenException('Only someone with publishing rights can change a translation that is shown on the website. Save it as a draft instead.');
    }
  }

  private lang(value: string): Lang {
    if (!isLang(value)) throw new NotFoundException();
    return value;
  }

  private async originalLang(t: Target): Promise<Lang> {
    const saved = await this.prisma.contentLanguage.findUnique({ where: { entity_entityId: { entity: t.entity, entityId: t.entityId } } });
    if (isLang(saved?.lang)) return saved.lang;
    // Not chosen: Ge'ez letters mean Amharic, otherwise English.
    return leaves(t.texts, t.record).some((l) => /[\u1200-\u137f]/.test(l.text)) ? 'am' : 'en';
  }

  private async present(t: Target) {
    const [services, original, rows] = await Promise.all([
      this.translator.list(),
      this.originalLang(t),
      this.prisma.translation.findMany({ where: { entity: t.entity, entityId: t.entityId } }),
    ]);
    return {
      original,
      services,
      byHand: BY_HAND,
      texts: leaves(t.texts, t.record).map(({ path, text }) => ({ path, text })),
      translations: Object.fromEntries(rows.map((r) => {
        const stored = r as unknown as StoredTexts;
        return [r.lang, { texts: stored.fields ?? {}, checked: r.checked, outdated: outdated(t.texts, t.record, { fields: stored.fields ?? {}, source: stored.source }), updatedAt: r.updatedAt }];
      })),
    };
  }

  @Get()
  async get(@CurrentUser() user: AuthUser, @Param('path') path: string, @Param('id') id: string) {
    return this.present(await this.target(user, path, id, 'read'));
  }

  /** Which language the original is written in. */
  @Put('original')
  async setOriginal(@CurrentUser() user: AuthUser, @Param('path') path: string, @Param('id') id: string, @Body() body: unknown) {
    const t = await this.target(user, path, id, 'update');
    const { lang } = z.object({ lang: z.enum(['en', 'am', 'om']) }).parse(body);
    const key = { entity: t.entity, entityId: t.entityId };
    if (await this.prisma.translation.findUnique({ where: { entity_entityId_lang: { ...key, lang } } })) {
      throw new BadRequestException('There is already a translation in this language. Delete that translation first.');
    }
    await this.prisma.contentLanguage.upsert({ where: { entity_entityId: key }, create: { ...key, lang }, update: { lang } });
    return this.present(t);
  }

  @Put(':lang')
  async save(@CurrentUser() user: AuthUser, @Param('path') path: string, @Param('id') id: string, @Param('lang') langParam: string, @Body() body: unknown) {
    const lang = this.lang(langParam);
    const t = await this.target(user, path, id, 'update');
    const input = saveSchema.parse(body);
    if (lang === (await this.originalLang(t))) throw new BadRequestException('The original is already written in this language.');
    const where = { entity_entityId_lang: { entity: t.entity, entityId: t.entityId, lang } };
    const before = await this.prisma.translation.findUnique({ where });
    if (input.checked || before?.checked) this.assertMayShow(user, t);
    const stored = mergeTexts(t.texts, t.record, input.texts, before as unknown as StoredTexts | null, input.checked);
    if (!Object.keys(stored.fields).length) throw new BadRequestException('Write at least one translated text first.');
    const data = { fields: stored.fields, source: stored.source, checked: input.checked, updatedById: user.id };
    await this.prisma.translation.upsert({ where, create: { entity: t.entity, entityId: t.entityId, lang, ...data }, update: data });
    await this.audit.log(user, 'update', t.entity, t.entityId, {
      branchId: t.branchId,
      summary: `${t.name} (${NAMES[lang]} translation, ${input.checked ? 'checked' : 'draft'})`,
    });
    return this.present(t);
  }

  /** A machine translation of one text, for staff to correct. Nothing is saved. */
  @Post(':lang/suggest')
  @HttpCode(200)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async suggest(@CurrentUser() user: AuthUser, @Param('path') path: string, @Param('id') id: string, @Param('lang') langParam: string, @Body() body: unknown) {
    const lang = this.lang(langParam);
    const t = await this.target(user, path, id, 'update');
    const input = z.object({ path: z.string().max(120), service: z.string().max(20).optional() }).parse(body);
    // Only the website texts of this record can be sent to the service.
    const leaf = leaves(t.texts, t.record).find((l) => l.path === input.path);
    if (!leaf || BY_HAND.includes(leaf.path)) throw new BadRequestException('This text has to be translated by a person.');
    if (leaf.text.length > MAX_TEXT) throw new BadRequestException('This text is too long to translate automatically.');
    const from = await this.originalLang(t);
    if (from === lang) throw new BadRequestException('The original is already written in this language.');
    return this.translator.translate(leaf.text, from, lang, input.service);
  }

  @Delete(':lang')
  async remove(@CurrentUser() user: AuthUser, @Param('path') path: string, @Param('id') id: string, @Param('lang') langParam: string) {
    const lang = this.lang(langParam);
    const t = await this.target(user, path, id, 'update');
    const where = { entity_entityId_lang: { entity: t.entity, entityId: t.entityId, lang } };
    const before = await this.prisma.translation.findUnique({ where });
    if (!before) throw new NotFoundException();
    if (before.checked) this.assertMayShow(user, t);
    await this.prisma.translation.delete({ where });
    await this.audit.log(user, 'delete', t.entity, t.entityId, { branchId: t.branchId, summary: `${t.name} (${NAMES[lang]} translation)` });
    return this.present(t);
  }
}
