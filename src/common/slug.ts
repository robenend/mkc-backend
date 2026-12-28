export function slugify(input: string): string {
  const slug = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ሀ-፿]+/g, '-') // keep Latin letters, digits and Ethiopic script
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'item';
}

type SlugDelegate = { findFirst(args: any): Promise<any> };

/** Returns `base`, or `base-2`, `base-3`… so that no other record uses it. */
export async function uniqueSlug(delegate: SlugDelegate, source: string, excludeId?: string): Promise<string> {
  const base = slugify(source);
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    const clash = await delegate.findFirst({
      where: { slug: candidate, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
      select: { id: true },
    });
    if (!clash) return candidate;
  }
  return `${base}-${Date.now()}`;
}
