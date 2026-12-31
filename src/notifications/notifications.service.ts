import { Injectable, Logger } from '@nestjs/common';
import { NotificationType, Prisma, Role } from '@prisma/client';
import { AuthUser, PERMISSIONS, REQUEST_ADMIN_ROLES, Resource, RESTRICTED_DATA_ROLES } from '../auth/permissions';
import { PrismaService } from '../prisma.service';
import { formatChurchTime } from '../common/time';
import { ClassChange, classChangeNote, formatWhen, label as tl, Lang, scheduleText, staffNotification, StaffNote, tr } from '../telegram/messages';
import { TelegramService } from '../telegram/telegram.service';

/**
 * A notification to save, plus how to say it on Telegram in each language. The in-app text is
 * stored in English; without `tg`, Telegram gets the title and body as written.
 */
type NotificationRow = Prisma.NotificationCreateManyInput & { tg?: (lang: Lang) => StaffNote };

/** What a content record is called in messages, by audit entity name. */
export const ENTITY_LABELS: Record<string, string> = {
  Sermon: 'sermon',
  Event: 'event',
  NewsPost: 'news post',
  Ministry: 'ministry page',
  Campaign: 'giving campaign',
};

export interface ReviewTarget {
  /** Permission key, e.g. "sermons". */
  resource: Resource;
  /** Audit entity name, e.g. "Sermon". */
  entity: string;
  /** Management path segment, e.g. "sermons". */
  path: string;
  record: { id: string; title?: string | null; name?: string | null; branchId?: string | null };
}

/** Roles allowed to publish (approve) a resource. */
export function publisherRoles(resource: Resource): Role[] {
  return (Object.keys(PERMISSIONS) as Role[]).filter((r) => PERMISSIONS[r][resource]?.includes('publish'));
}

export interface RequestInfo {
  id: string;
  type: 'CONTACT' | 'VOLUNTEER' | 'PRAYER';
  name: string | null;
  subject: string | null;
  restricted: boolean;
}

const APPLICATION_LABELS: Record<string, string> = { MEMBERSHIP: 'membership application', REGISTRATION: 'registration', BAPTISM: 'baptism registration', TRANSFER: 'transfer application' };

const REQUEST_LABELS: Record<RequestInfo['type'], string> = { PRAYER: 'prayer request', CONTACT: 'contact message', VOLUNTEER: 'volunteer offer' };

/** One line about a request for a notification. Never includes the message itself. */
function requestLine(sub: RequestInfo, lang: Lang = 'en') {
  if (sub.restricted) return sub.subject ? tr('topicLine', lang, { subject: sub.subject }) : tr('openToRead', lang);
  const from = tr('from', lang, { name: sub.name || tr('noName', lang) });
  return sub.subject ? `${from} · ${sub.subject}` : from;
}

const REQUEST_ICONS: Record<RequestInfo['type'], string> = { PRAYER: '🙏', CONTACT: '✉️', VOLUNTEER: '🤝' };

const titleOf = (t: ReviewTarget) => t.record.title ?? t.record.name ?? 'Untitled';
const labelOf = (t: ReviewTarget) => ENTITY_LABELS[t.entity] ?? t.entity.toLowerCase();

/**
 * Creates in-app notifications for the review workflow. Failures are logged, never thrown:
 * saving content must not fail because a notification could not be written.
 */
@Injectable()
export class NotificationService {
  private readonly log = new Logger('Notifications');

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramService,
  ) {}

  /** Saves in-app notifications and mirrors each one to the recipient's Telegram, if connected. */
  private async store(rows: NotificationRow[]) {
    if (rows.length === 0) return;
    await this.prisma.notification.createMany({ data: rows.map(({ tg: _tg, ...row }) => row) });
    for (const r of rows) {
      void this.telegram.sendToUsers([r.userId], (ctx) => staffNotification(ctx, r.tg?.(ctx.lang) ?? { title: r.title, body: r.body }), r.link);
    }
  }

  /** A new membership, baptism or transfer application: tell administrators and pastors. */
  async applicationReceived(app: { id: string; type: string; fullName: string }, roles: Role[]) {
    try {
      const users = await this.prisma.user.findMany({ where: { active: true, role: { in: roles } }, select: { id: true } });
      const label = APPLICATION_LABELS[app.type] ?? 'application';
      await this.store(
        users.map((u) => ({
          userId: u.id,
          type: NotificationType.APPLICATION_RECEIVED,
          title: `New ${label}`,
          body: `From ${app.fullName}`,
          tg: (lang) => ({ icon: '📝', title: tr('newThing', lang, { label: tl(label, lang) }), body: tr('from', lang, { name: app.fullName }) }),
          link: `/manage/applications/${app.id}`,
          entity: 'Application',
          entityId: app.id,
        })),
      );
    } catch (e) {
      this.log.warn(`Could not send application notifications: ${(e as Error).message}`);
    }
  }

  /** Something changed about a class session (tells the teacher and assistant). */
  async classChanged(actor: AuthUser, userIds: string[], cls: { id: string; name: string; course?: { ethiopianTime: boolean } }, change: ClassChange) {
    try {
      const ethiopian = cls.course?.ethiopianTime ?? false;
      // Stored (in-app) text, in English as before.
      const STAFF_TITLES = { cancelled: 'Class cancelled', moved: 'Class moved', room: 'Room changed', restored: 'Class back on' } as const;
      const title =
        change.kind === 'teacher' ? `${actor.name} made you the teacher of a class`
        : change.kind === 'times' ? `Class times changed by ${actor.name}`
        : `${STAFF_TITLES[change.kind]} by ${actor.name}`;
      const body =
        change.kind === 'teacher' ? (change.sessions !== undefined ? `${change.sessions} sessions scheduled` : cls.name)
        : change.kind === 'times' ? scheduleText(change.slots, 'en', ethiopian).join(', ')
        : ethiopian ? formatWhen(change.startsAt, null, 'en', undefined, true)
        : formatChurchTime(change.startsAt);
      await this.store(
        [...new Set(userIds)].filter((id) => id !== actor.id).map((userId) => ({
          userId,
          actorId: actor.id,
          type: NotificationType.CLASS_CHANGED,
          title,
          body: change.kind === 'teacher' && change.sessions === undefined ? body : `${cls.name} — ${body}`,
          link: `/manage/classes/${cls.id}`,
          tg: (lang) => classChangeNote(lang, actor.name, cls.name, change, undefined, ethiopian),
          entity: 'ChurchClass',
          entityId: cls.id,
        })),
      );
    } catch (e) {
      this.log.warn(`Could not send class notification: ${(e as Error).message}`);
    }
  }

  /** Someone sent content for approval: tell everyone who can publish it. */
  async reviewRequested(actor: AuthUser, target: ReviewTarget) {
    try {
      const users = await this.prisma.user.findMany({
        where: { active: true, role: { in: publisherRoles(target.resource) }, id: { not: actor.id } },
        select: { id: true, role: true, branches: { select: { branchId: true } } },
      });
      // A branch-scoped publisher only hears about their own branches' content.
      const branchId = target.record.branchId ?? null;
      const recipients = users.filter((u) => {
        const scoped = (u.role === 'BRANCH_ADMIN' || u.role === 'PASTOR') && u.branches.length > 0;
        return !scoped || (!!branchId && u.branches.some((b) => b.branchId === branchId));
      });
      // A resubmission replaces the earlier unread request rather than piling up.
      await this.prisma.notification.deleteMany({
        where: { entity: target.entity, entityId: target.record.id, type: 'REVIEW_REQUESTED', readAt: null },
      });
      if (recipients.length === 0) return;
      const label = labelOf(target);
      await this.store(recipients.map((u) => ({
          userId: u.id,
          actorId: actor.id,
          type: NotificationType.REVIEW_REQUESTED,
          title: `${actor.name} submitted a ${label} for approval`,
          body: titleOf(target),
          tg: (lang) => ({ icon: '📤', title: tr('submitted', lang, { actor: actor.name, label: tl(label, lang) }), body: titleOf(target) }),
          link: `/manage/${target.path}/${target.record.id}`,
          entity: target.entity,
          entityId: target.record.id,
        })),
      );
    } catch (e) {
      this.log.warn(`Could not send review notifications: ${(e as Error).message}`);
    }
  }

  /** A reviewer published or sent back content: close the request and tell the person who submitted it. */
  async reviewed(actor: AuthUser, target: ReviewTarget, outcome: 'approved' | 'returned', note?: string) {
    try {
      const request = await this.prisma.notification.findFirst({
        where: { entity: target.entity, entityId: target.record.id, type: 'REVIEW_REQUESTED' },
        orderBy: { createdAt: 'desc' },
        select: { actorId: true },
      });
      // The request is dealt with, for every reviewer.
      await this.prisma.notification.updateMany({
        where: { entity: target.entity, entityId: target.record.id, type: 'REVIEW_REQUESTED', readAt: null },
        data: { readAt: new Date() },
      });
      const submitterId = request?.actorId;
      if (!submitterId || submitterId === actor.id) return;
      const label = labelOf(target);
      const approved = outcome === 'approved';
      await this.store([{
          userId: submitterId,
          actorId: actor.id,
          type: approved ? NotificationType.APPROVED : NotificationType.CHANGES_REQUESTED,
          title: approved ? `${actor.name} approved your ${label}` : `${actor.name} sent your ${label} back for changes`,
          body: note?.trim() ? `${titleOf(target)} — “${note.trim()}”` : titleOf(target),
          tg: (lang) => ({
            icon: approved ? '✅' : '↩️',
            title: tr(approved ? 'approved' : 'returned', lang, { actor: actor.name, label: tl(label, lang) }),
            body: titleOf(target),
            note: note?.trim() || null,
          }),
          link: `/manage/${target.path}/${target.record.id}`,
          entity: target.entity,
          entityId: target.record.id,
        },
      ]);
    } catch (e) {
      this.log.warn(`Could not send review outcome notification: ${(e as Error).message}`);
    }
  }

  /* ------------------------------------------------------------ requests */

  /** A new prayer request, contact message or volunteer offer arrived: tell the administrators. */
  async requestReceived(sub: RequestInfo) {
    try {
      const roles = sub.restricted ? RESTRICTED_DATA_ROLES : REQUEST_ADMIN_ROLES;
      const users = await this.prisma.user.findMany({ where: { active: true, role: { in: roles } }, select: { id: true } });
      if (users.length === 0) return;
      const label = REQUEST_LABELS[sub.type];
      await this.store(users.map((u) => ({
          userId: u.id,
          type: NotificationType.REQUEST_RECEIVED,
          title: sub.restricted ? `New confidential ${label}` : `New ${label}`,
          body: requestLine(sub),
          tg: (lang) => ({
            icon: sub.restricted ? '🔒' : REQUEST_ICONS[sub.type],
            title: tr(sub.restricted ? 'newConfidential' : 'newThing', lang, { label: tl(label, lang) }),
            body: requestLine(sub, lang),
          }),
          link: `/manage/requests/${sub.id}`,
          entity: 'Submission',
          entityId: sub.id,
        })),
      );
    } catch (e) {
      this.log.warn(`Could not send new request notifications: ${(e as Error).message}`);
    }
  }

  /** An administrator assigned a request: tell the assignee (and withdraw it from a previous one). */
  async requestAssigned(actor: AuthUser, sub: RequestInfo, assigneeId: string | null, previousId: string | null, note?: string | null) {
    try {
      if (previousId && previousId !== assigneeId) {
        await this.prisma.notification.deleteMany({
          where: { userId: previousId, entity: 'Submission', entityId: sub.id, type: 'REQUEST_ASSIGNED' },
        });
      }
      if (!assigneeId || assigneeId === actor.id) return;
      const label = REQUEST_LABELS[sub.type];
      await this.store([{
          userId: assigneeId,
          actorId: actor.id,
          type: NotificationType.REQUEST_ASSIGNED,
          title: `${actor.name} assigned you a ${label}`,
          body: note?.trim() ? `${requestLine(sub)} — “${note.trim().slice(0, 240)}”` : requestLine(sub),
          tg: (lang) => ({
            icon: '📌',
            title: tr('assigned', lang, { actor: actor.name, label: tl(label, lang) }),
            body: requestLine(sub, lang),
            note: note?.trim().slice(0, 240) || null,
          }),
          link: `/manage/requests/${sub.id}`,
          entity: 'Submission',
          entityId: sub.id,
        },
      ]);
    } catch (e) {
      this.log.warn(`Could not send assignment notification: ${(e as Error).message}`);
    }
  }

  /** The assignee changed the status: tell whoever assigned it. */
  async requestUpdated(actor: AuthUser, sub: RequestInfo, assignedById: string | null, statusLabel: string) {
    try {
      if (!assignedById || assignedById === actor.id) return;
      const label = REQUEST_LABELS[sub.type];
      await this.store([{
          userId: assignedById,
          actorId: actor.id,
          type: NotificationType.REQUEST_UPDATED,
          title: `${actor.name} marked a ${label} as ${statusLabel.toLowerCase()}`,
          body: requestLine(sub),
          tg: (lang) => ({
            icon: '🔄',
            title: tr('statusChanged', lang, { actor: actor.name, label: tl(label, lang), status: tl(statusLabel.toLowerCase(), lang) }),
            body: requestLine(sub, lang),
          }),
          link: `/manage/requests/${sub.id}`,
          entity: 'Submission',
          entityId: sub.id,
        },
      ]);
    } catch (e) {
      this.log.warn(`Could not send request update notification: ${(e as Error).message}`);
    }
  }

  /** Who submitted each record for review most recently, and when. */
  async submitters(entity: string, ids: string[]): Promise<Map<string, { name: string | null; at: Date; actorId: string | null }>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.notification.findMany({
      where: { entity, entityId: { in: ids }, type: 'REVIEW_REQUESTED' },
      orderBy: { createdAt: 'desc' },
      distinct: ['entityId'],
      select: { entityId: true, createdAt: true, actorId: true, actor: { select: { name: true } } },
    });
    return new Map(rows.map((r) => [r.entityId!, { name: r.actor?.name ?? null, at: r.createdAt, actorId: r.actorId }]));
  }
}
