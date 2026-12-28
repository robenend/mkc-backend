import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthUser } from '../auth/permissions';
import { PrismaService } from '../prisma.service';

const SKIP_FIELDS = new Set(['updatedAt', 'createdAt', 'passwordHash', 'messageEnc', 'notesEnc', 'tokenVersion']);

/** Compact before/after record of the fields that changed (long text is truncated). */
export function diffRecords(before: Record<string, any> | null, after: Record<string, any> | null) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const norm = (v: unknown) => {
    if (v instanceof Date) return v.toISOString();
    if (v !== null && typeof v === 'object') v = JSON.stringify(v);
    if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
    return v ?? null;
  };
  for (const key of keys) {
    if (SKIP_FIELDS.has(key)) continue;
    const from = norm(before?.[key]);
    const to = norm(after?.[key]);
    if (String(from) !== String(to)) changes[key] = { from, to };
  }
  return changes;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(
    user: AuthUser | null,
    action: string,
    entity: string,
    entityId?: string | null,
    extra: { branchId?: string | null; summary?: string; changes?: object } = {},
  ) {
    await this.prisma.auditLog.create({
      data: {
        userId: user?.id,
        action,
        entity,
        entityId: entityId ?? undefined,
        branchId: extra.branchId ?? undefined,
        summary: extra.summary?.slice(0, 300),
        changes: (extra.changes as Prisma.InputJsonValue) ?? undefined,
      },
    });
  }
}
