/** Prisma `where` fragment for content visible to the public right now. */
export function publicContentWhere(now = new Date(), opts: { branchRelation?: boolean } = { branchRelation: true }) {
  const and: object[] = [
    { status: { in: ['PUBLISHED', 'SCHEDULED'] } },
    { OR: [{ publishAt: null }, { publishAt: { lte: now } }] },
  ];
  // Content belonging to a disabled branch is hidden.
  if (opts.branchRelation !== false) and.push({ OR: [{ branchId: null }, { branch: { enabled: true } }] });
  return { AND: and };
}

export function isPubliclyVisible(item: { status: string; publishAt: Date | null }, now = new Date()) {
  return (item.status === 'PUBLISHED' || item.status === 'SCHEDULED') && (!item.publishAt || item.publishAt <= now);
}
