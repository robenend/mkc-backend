import {
  BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertBranchAccess, assertCan, AuthUser, isBranchScoped } from '../auth/permissions';
import { inIdOrder, matchesText, orderKeys, sortByKeys } from '../common/encrypted-query';
import { isEncryptedPath } from '../common/field-encryption';
import { slugify } from '../common/slug';
import { optId, optText, pageParams, sortParam, str } from '../common/validation';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { StorageService } from './storage.service';

/** Allowed upload types. SVG and HTML are excluded because they can carry scripts. */
const ALLOWED: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'video/mp4': 'mp4',
};

/** Check the file's leading bytes match its declared type, so a renamed file cannot slip through. */
export function sniffMatches(mime: string, buf: Buffer): boolean {
  const hex = buf.subarray(0, 16).toString('hex');
  const ascii = buf.subarray(0, 16).toString('latin1');
  switch (mime) {
    case 'image/jpeg': return hex.startsWith('ffd8ff');
    case 'image/png': return hex.startsWith('89504e470d0a1a0a');
    case 'image/gif': return ascii.startsWith('GIF8');
    case 'image/webp': return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP';
    case 'image/avif': return ascii.slice(4, 8) === 'ftyp';
    case 'application/pdf': return ascii.startsWith('%PDF');
    case 'audio/mpeg': return ascii.startsWith('ID3') || hex.startsWith('fff') ;
    case 'audio/mp4': case 'audio/x-m4a': case 'video/mp4': return ascii.slice(4, 8) === 'ftyp';
    case 'audio/ogg': return ascii.startsWith('OggS');
    case 'audio/wav': return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE';
    default: return false;
  }
}

@Controller('manage/media')
@UseGuards(AuthGuard)
export class MediaController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  private scope(user: AuthUser) {
    // Branch staff see shared (central) media plus their own branches' uploads.
    return isBranchScoped(user) ? { OR: [{ branchId: null }, { branchId: { in: user.branchIds } }] } : {};
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'media', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 40, 200);
    const and: object[] = [this.scope(user)];
    const q = str(query.q);
    if (str(query.kind)) and.push({ mimeType: { startsWith: str(query.kind) } });
    const folder = str(query.folder);
    // File names, descriptions and folders are encrypted, so they are searched and sorted here.
    const orderBy = sortParam(query, ['filename', 'size', 'mimeType', 'createdAt', 'folder'], { createdAt: 'desc' });
    const keys = orderKeys(orderBy);
    const sortHere = keys.some(([path]) => isEncryptedPath('Media', path));
    const [rows, inFolders] = await Promise.all([
      this.prisma.media.findMany({ where: { AND: and }, orderBy: sortHere ? { id: 'asc' } : orderBy, select: { id: true, filename: true, alt: true, folder: true } }),
      this.prisma.media.findMany({ where: { AND: [this.scope(user), { folder: { not: null } }] }, select: { folder: true } }),
    ]);
    const found = rows.filter((m) => (!q || matchesText(m, ['filename', 'alt'], q)) && (!folder || m.folder === folder));
    const ids = (sortHere ? sortByKeys(found, keys) : found).slice(skip, skip + take).map((m) => m.id);
    const items = await inIdOrder(ids, (where) => this.prisma.media.findMany({ where }));
    return { items, total: found.length, page, pageSize, folders: [...new Set(inFolders.map((f) => f.folder))].sort() };
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: config.storage.maxUploadBytes } }))
  async upload(@CurrentUser() user: AuthUser, @UploadedFile() file: Express.Multer.File | undefined, @Body() body: Record<string, unknown>) {
    assertCan(user, 'media', 'create');
    if (!file) throw new BadRequestException('Choose a file to upload');
    const ext = ALLOWED[file.mimetype];
    if (!ext || !sniffMatches(file.mimetype, file.buffer)) {
      throw new BadRequestException('This file type is not allowed. Use JPEG, PNG, WebP, GIF, AVIF, PDF, MP3, M4A, OGG, WAV or MP4.');
    }
    const meta = z.object({ alt: optText(300), folder: optText(60), branchId: optId() }).parse(body);
    if (file.mimetype.startsWith('image/') && !meta.alt) throw new BadRequestException('Describe the image (alt text) for people using screen readers');
    const branchId = meta.branchId ?? (isBranchScoped(user) ? user.branchIds[0] ?? null : null);
    assertBranchAccess(user, branchId);
    const base = slugify(file.originalname.replace(/\.[^.]+$/, '')).slice(0, 50);
    const now = new Date();
    const key = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${base}-${randomBytes(6).toString('hex')}.${ext}`;
    const url = await this.storage.put(key, file.buffer, file.mimetype);
    const media = await this.prisma.media.create({
      data: {
        storageKey: key,
        url,
        filename: file.originalname.slice(0, 200),
        mimeType: file.mimetype,
        size: file.size,
        alt: meta.alt,
        folder: meta.folder ? slugify(meta.folder) : null,
        branchId,
        uploadedById: user.id,
      },
    });
    await this.audit.log(user, 'create', 'Media', media.id, { branchId, summary: media.filename });
    return media;
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'media', 'update');
    const input = z.object({ alt: optText(300), folder: optText(60) }).parse(body);
    const media = await this.prisma.media.findFirst({ where: { AND: [{ id }, this.scope(user)] } });
    if (!media) throw new NotFoundException();
    assertBranchAccess(user, media.branchId);
    const updated = await this.prisma.media.update({
      where: { id },
      data: { alt: input.alt, folder: input.folder === undefined ? undefined : input.folder ? slugify(input.folder) : null },
    });
    await this.audit.log(user, 'update', 'Media', id, { branchId: media.branchId, summary: media.filename });
    return updated;
  }

  /** Where a file's URL is referenced. Used to prevent deleting files that are in use. */
  @Get(':id/usage')
  async usage(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'media', 'read');
    const media = await this.prisma.media.findFirst({ where: { AND: [{ id }, this.scope(user)] } });
    if (!media) throw new NotFoundException();
    return this.findUsage(media.url);
  }

  private async findUsage(url: string) {
    const eq = (...fields: string[]) => ({ OR: fields.map((f) => ({ [f]: url })) });
    const pick = { id: true } as const;
    // Staff and speaker photo links are encrypted, so they are compared here.
    const withPhoto = <T extends { photoUrl: string | null }>(rows: T[]) => rows.filter((r) => r.photoUrl === url);
    const [branches, staff, ministries, sermons, events, news, campaigns, speakers, jsonRefs] = await Promise.all([
      this.prisma.branch.findMany({ where: eq('bannerUrl', 'logoUrl'), select: { ...pick, name: true } }),
      this.prisma.staffMember.findMany({ where: { photoUrl: { not: null } }, select: { ...pick, name: true, photoUrl: true } }).then(withPhoto),
      this.prisma.ministry.findMany({ where: eq('imageUrl'), select: { ...pick, name: true } }),
      this.prisma.sermon.findMany({ where: eq('imageUrl', 'audioUrl', 'videoUrl'), select: { ...pick, title: true } }),
      this.prisma.event.findMany({ where: eq('imageUrl'), select: { ...pick, title: true } }),
      this.prisma.newsPost.findMany({ where: { OR: [{ imageUrl: url }, { body: { contains: url } }] }, select: { ...pick, title: true } }),
      this.prisma.campaign.findMany({ where: eq('imageUrl'), select: { ...pick, title: true } }),
      this.prisma.speaker.findMany({ where: { photoUrl: { not: null } }, select: { ...pick, name: true, photoUrl: true } }).then(withPhoto),
      this.prisma.$queryRaw<{ kind: string; label: string }[]>`
        SELECT 'Branch gallery' AS kind, name AS label FROM "Branch" WHERE gallery::text LIKE '%' || ${url} || '%'
        UNION ALL
        SELECT 'Setting' AS kind, key AS label FROM "Setting" WHERE value::text LIKE '%' || ${url} || '%'`,
    ]);
    const uses = [
      ...branches.map((b) => ({ kind: 'Branch', label: b.name })),
      ...staff.map((s) => ({ kind: 'Staff', label: s.name })),
      ...ministries.map((m) => ({ kind: 'Ministry', label: m.name })),
      ...sermons.map((s) => ({ kind: 'Sermon', label: s.title })),
      ...events.map((e) => ({ kind: 'Event', label: e.title })),
      ...news.map((n) => ({ kind: 'News', label: n.title })),
      ...campaigns.map((c) => ({ kind: 'Campaign', label: c.title })),
      ...speakers.map((s) => ({ kind: 'Speaker', label: s.name })),
      ...jsonRefs,
    ];
    return { inUse: uses.length > 0, uses };
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'media', 'delete');
    const media = await this.prisma.media.findFirst({ where: { AND: [{ id }, this.scope(user)] } });
    if (!media) throw new NotFoundException();
    assertBranchAccess(user, media.branchId);
    const usage = await this.findUsage(media.url);
    if (usage.inUse) {
      throw new BadRequestException({
        message: `This file is still used by: ${usage.uses.map((u) => `${u.kind} "${u.label}"`).join(', ')}. Remove it there first.`,
        uses: usage.uses,
      });
    }
    await this.storage.remove(media.storageKey);
    await this.prisma.media.delete({ where: { id } });
    await this.audit.log(user, 'delete', 'Media', id, { branchId: media.branchId, summary: media.filename });
    return { ok: true };
  }
}
