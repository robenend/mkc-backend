// Production-safe seed: creates the first super administrator, default settings,
// and structural categories. It never creates sample content.
// Usage: SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... npm run db:seed
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { emailHash, seal } from './seal.mts';

const prisma = new PrismaClient();

async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? '';
  const name = process.env.SEED_ADMIN_NAME ?? 'System Administrator';

  if (!email) throw new Error('Set SEED_ADMIN_EMAIL');
  const existing = await prisma.user.findFirst({ where: { OR: [{ emailHash: emailHash(email) }, { email }] } });
  if (existing) {
    console.log(`Administrator ${email} already exists — leaving it unchanged.`);
  } else {
    if (password.length < 12 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      throw new Error('Set SEED_ADMIN_PASSWORD to at least 12 characters with letters and numbers');
    }
    await prisma.user.create({
      data: { email: seal(email), emailHash: emailHash(email), name: seal(name), role: 'SUPER_ADMIN', passwordHash: await bcrypt.hash(password, 12) },
    });
    console.log(`Created super administrator ${email}.`);
  }

  const orgName = process.env.SEED_ORG_NAME ?? '';
  const org = await prisma.setting.findUnique({ where: { key: 'organization' } });
  if (!org) {
    await prisma.setting.create({ data: { key: 'organization', value: { name: orgName, beliefs: [] } } });
    console.log('Created organization settings. Fill in the details under Manage → Settings.');
  }

  // Structural categories from the plan. Content itself is always entered by staff.
  const newsCategories = ['Announcements', 'Outreach Stories', 'Humanitarian Reports', 'Testimonies'];
  for (const cat of newsCategories) {
    const slug = cat.toLowerCase().replace(/\s+/g, '-');
    await prisma.category.upsert({ where: { slug }, create: { slug, name: cat }, update: {} });
  }
  console.log('Ensured news categories.');
}

main()
  .catch((e) => {
    console.error(e.message ?? e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
