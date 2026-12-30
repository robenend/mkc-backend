import type { PrismaService } from '../prisma.service';

/** Digits only (and a leading +251 / 0 made comparable), so "0911 22 33 44" matches "+251911223344". */
export function normalizePhone(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('251')) return digits.slice(3);
  if (digits.startsWith('0')) return digits.slice(1);
  return digits;
}

/**
 * Whose Telegram number this is: the person it is recorded for as a Telegram number, else the people whose
 * main phone it is and who have no other Telegram number.
 */
export function matchTelegramPhone<P extends { phone: string | null; telegramPhone: string | null }>(people: P[], phone: string): P[] {
  const key = normalizePhone(phone);
  if (key.length < 7) return [];
  const own = people.filter((p) => normalizePhone(p.telegramPhone) === key);
  return own.length ? own : people.filter((p) => !p.telegramPhone && normalizePhone(p.phone) === key);
}

/** People in the register with the same phone number, however it was typed. Phones are encrypted, so they are compared here. */
export async function findPeopleByPhone(prisma: PrismaService, phone: string | null | undefined, take = 10) {
  const key = normalizePhone(phone);
  if (key.length < 7) return [];
  const all = await prisma.person.findMany({ where: { phone: { not: null } }, select: { id: true, phone: true } });
  const ids = all.filter((p) => normalizePhone(p.phone) === key).map((p) => p.id);
  if (!ids.length) return [];
  return prisma.person.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: 'asc' }, take });
}
