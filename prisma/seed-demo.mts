// DEVELOPMENT / TEST ONLY: fills the database with sample content for one congregation, so the website
// and management area can be tried out. Refuses to run when NODE_ENV=production.
//
//   npm run prisma:seed:demo               add the sample content (safe to run again)
//   npm run prisma:seed:demo -- --remove   delete every sample record before going live
//
// Every sample record has a slug, email or reference starting with "sample", and sample people are
// marked "(sample)", so they are easy to spot and the --remove option can find them all.
// Settings are only filled in where they are still empty; existing settings are never overwritten.
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { emailHash, encrypt, open, seal, sealFields } from './seal.mts';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to load sample content in production.');
  process.exit(1);
}

const prisma = new PrismaClient();
const day = 86_400_000;
const now = Date.now();
const at = (days: number, hour = 10, minute = 0) => {
  const d = new Date(now + days * day);
  d.setHours(hour, minute, 0, 0);
  return d;
};

const SAMPLE_USERS = [
  { email: 'sample.churchadmin@example.org', name: 'Church Administrator (sample)', role: 'NATIONAL_ADMIN' },
  { email: 'sample.office@example.org', name: 'Office Administrator (sample)', role: 'BRANCH_ADMIN' },
  { email: 'sample.pastor@example.org', name: 'Pastor (sample)', role: 'PASTOR' },
  { email: 'sample.editor@example.org', name: 'Content Editor (sample)', role: 'CONTENT_EDITOR' },
  { email: 'sample.accountant@example.org', name: 'Accountant (sample)', role: 'ACCOUNTANT' },
  { email: 'sample.viewer@example.org', name: 'Viewer (sample)', role: 'VIEWER' },
] as const;

/** Emails are encrypted, so sample requests are found by reading them. */
const sampleRequestIds = async () =>
  (await prisma.submission.findMany({ select: { id: true, email: true } })).filter((s) => open(s.email)?.endsWith('@sample.example.org')).map((s) => s.id);

async function remove() {
  const s = { startsWith: 'sample-' };
  const users = await prisma.user.findMany({ where: { emailHash: { in: SAMPLE_USERS.map((u) => emailHash(u.email)) } }, select: { id: true } });
  const requestIds = await sampleRequestIds();
  const r = await prisma.$transaction([
    prisma.donation.deleteMany({ where: { txRef: { startsWith: 'SAMPLE-' } } }),
    prisma.submission.deleteMany({ where: { id: { in: requestIds } } }),
    prisma.sermon.deleteMany({ where: { slug: s } }),
    prisma.event.deleteMany({ where: { slug: s } }),
    prisma.newsPost.deleteMany({ where: { slug: s } }),
    prisma.staffMember.deleteMany({ where: { slug: s } }),
    prisma.campaign.deleteMany({ where: { slug: s } }),
    prisma.ministry.deleteMany({ where: { slug: s } }),
    prisma.speaker.deleteMany({ where: { slug: s } }),
    prisma.sermonCategory.deleteMany({ where: { slug: s } }),
    prisma.loginEvent.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } }),
    prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } }),
  ]);
  console.log(`Removed sample content: ${r.map((x) => x.count).reduce((a, b) => a + b, 0)} records.`);
  console.log('Settings filled in by the sample script were left in place: review them under Manage → Settings.');
}

/** Fills empty fields of a settings group, never overwriting what staff have entered. */
async function fillSetting(key: string, sample: Record<string, unknown>) {
  const row = await prisma.setting.findUnique({ where: { key } });
  const current = (row?.value ?? {}) as Record<string, unknown>;
  const merged = { ...current };
  const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
  const filled: string[] = [];
  for (const [k, v] of Object.entries(sample)) if (isEmpty(current[k])) { merged[k] = v; filled.push(k); }
  if (!filled.length) return;
  await prisma.setting.upsert({ where: { key }, create: { key, value: merged as object }, update: { value: merged as object } });
  console.log(`Settings "${key}": filled ${filled.join(', ')}`);
}

async function main() {
  // Settings ---------------------------------------------------------------------------------------
  await fillSetting('organization', {
    tagline: 'A church family growing in Christ and serving our city.',
    address: 'Bole Sub-city, Woreda 03, Addis Ababa, Ethiopia (sample address)',
    phone: '+251 11 000 0000',
    email: 'info@example.org',
    officeHours: 'Monday – Friday, 8:30 AM – 5:00 PM',
    serviceTimes: [
      { day: 'Sunday', time: '7:30 AM', label: 'Amharic worship service' },
      { day: 'Sunday', time: '10:00 AM', label: 'Afaan Oromoo worship service' },
      { day: 'Sunday', time: '12:30 PM', label: 'English & youth service' },
      { day: 'Wednesday', time: '6:00 PM', label: 'Bible study & prayer' },
    ],
  });
  await fillSetting('homepage', {
    heroSubtitle: 'Welcome home. Worship with us, grow in God’s Word and find a family that serves together.',
    presidentName: 'Senior Pastor (sample)',
    presidentTitle: 'Senior Pastor',
    presidentMessage:
      'Welcome to our church family! Whether you are visiting for the first time or have worshipped with us for years, we are glad you are here.\n\n' +
      'Our prayer is that every person who walks through our doors meets Jesus Christ, the one foundation, and finds a place to belong, grow and serve. Come as you are — there is a seat for you.',
    historySummary:
      'Our congregation began as a small home fellowship of a few families meeting for prayer and Bible study. By God’s grace it has grown into a vibrant church family that is part of the Meserete Kristos Church, ' +
      'worshipping in Amharic, Afaan Oromoo and English, and serving our neighbours through outreach, discipleship and care for those in need.',
    stats: [
      { value: '850+', label: 'Members' },
      { value: '12', label: 'Ministries' },
      { value: '24', label: 'Home fellowships' },
      { value: '30', label: 'Years of service' },
    ],
    givingCallToAction: 'Your generosity supports worship, discipleship and outreach in our city and beyond.',
  });

  // Ministries ---------------------------------------------------------------------------------------
  const ministries = [
    ['youth', 'Youth Ministry', 'Helping young people follow Jesus through worship, Bible study, mentoring and service.'],
    ['children', 'Children’s Ministry', 'Sunday school and holiday programmes where children learn about God’s love in a safe, joyful place.'],
    ['worship', 'Worship & Music', 'Choirs and worship teams leading the congregation in praise in Amharic, Afaan Oromoo and English.'],
    ['prayer', 'Prayer Ministry', 'Weekly prayer meetings, a prayer chain and pastoral care for those going through hard times.'],
    ['evangelism', 'Evangelism & Outreach', 'Sharing the good news in our neighbourhood and supporting church planting in rural areas.'],
    ['women', 'Women’s Fellowship', 'Women encouraging one another through Bible study, prayer and practical care for families.'],
  ] as const;
  const ministryIds: Record<string, string> = {};
  for (const [i, [slug, name, summary]] of ministries.entries()) {
    const m = await prisma.ministry.upsert({
      where: { slug: `sample-${slug}` },
      update: {},
      create: {
        slug: `sample-${slug}`, name, summary, status: 'PUBLISHED', featured: i < 3, sortOrder: i,
        description: `${summary}\n\nEveryone is welcome to take part. Speak to a pastor after the service or send us a message through the contact page to get involved.`,
      },
    });
    ministryIds[slug] = m.id;
  }

  // Leadership & staff -------------------------------------------------------------------------------
  const staff = [
    ['senior-pastor', 'Senior Pastor (sample)', 'Senior Pastor', 'Leads the congregation in preaching, vision and pastoral care.', null],
    ['associate-pastor', 'Associate Pastor (sample)', 'Associate Pastor', 'Oversees discipleship, home fellowships and new members.', 'prayer'],
    ['youth-leader', 'Youth Leader (sample)', 'Youth Ministry Leader', 'Mentors students and young adults and leads the youth service.', 'youth'],
    ['worship-leader', 'Worship Leader (sample)', 'Worship Director', 'Coordinates the choirs and worship teams.', 'worship'],
    ['administrator', 'Church Administrator (sample)', 'Church Administrator', 'Runs the church office, finances and facilities.', null],
  ] as const;
  for (const [i, [slug, name, position, bio, ministry]] of staff.entries()) {
    await prisma.staffMember.upsert({
      where: { slug: `sample-${slug}` },
      update: {},
      create: { slug: `sample-${slug}`, name: seal(name), position: seal(position), bio: seal(bio), published: true, sortOrder: i, ministryId: ministry ? ministryIds[ministry] : null },
    });
  }

  // Sermons -----------------------------------------------------------------------------------------
  const speakers = await Promise.all(
    [
      { slug: 'senior', name: 'Senior Pastor (sample)', title: 'Senior Pastor' },
      { slug: 'associate', name: 'Associate Pastor (sample)', title: 'Associate Pastor' },
      // An invited preacher from another congregation.
      { slug: 'guest', name: 'Guest Speaker (sample)', title: 'Evangelist', guest: true, affiliation: 'Sample Fellowship Church' },
    ].map(({ slug, ...plain }) => {
      const data = sealFields(plain, 'name', 'title', 'affiliation');
      return prisma.speaker.upsert({ where: { slug: `sample-${slug}` }, update: data, create: { slug: `sample-${slug}`, ...data } });
    }),
  );
  const cats = await Promise.all(
    [['bible-study', 'Bible Study'], ['sunday-service', 'Sunday Service'], ['special', 'Special Service']].map(([slug, name]) =>
      prisma.sermonCategory.upsert({ where: { slug: `sample-${slug}` }, update: {}, create: { slug: `sample-${slug}`, name } }),
    ),
  );
  const sermons = [
    ['the-one-foundation', 'The One Foundation', '1 Corinthians 3:10-15', 0, 1],
    ['freedom-in-christ', 'Freedom in Christ', 'Galatians 5:1-15', 1, 0],
    ['walking-by-the-spirit', 'Walking by the Spirit', 'Galatians 5:16-26', 0, 0],
    ['the-good-shepherd', 'The Good Shepherd', 'John 10:1-18', 2, 1],
    ['faith-that-works', 'Faith That Works', 'James 2:14-26', 1, 1],
    ['hope-that-does-not-disappoint', 'Hope That Does Not Disappoint', 'Romans 5:1-11', 0, 2],
  ] as const;
  for (const [i, [slug, title, scripture, sp, cat]] of sermons.entries()) {
    await prisma.sermon.upsert({
      where: { slug: `sample-${slug}` },
      update: {},
      create: {
        slug: `sample-${slug}`, title, scripture, speakerId: speakers[sp].id, categoryId: cats[cat].id,
        preachedOn: at(-7 * i - ((new Date().getDay() + 7) % 7), 10),
        description: `A message from ${scripture}. Listen again or share it with a friend.`,
        status: 'PUBLISHED', featured: i === 0,
      },
    });
  }

  // Events ------------------------------------------------------------------------------------------
  const events = [
    ['youth-conference', 'Youth Conference', 'Three days of worship, teaching and fellowship for young people.', 9, 9, 'Main sanctuary', 'youth'],
    ['prayer-and-fasting', 'Night of Prayer', 'An evening of worship and prayer for our church, city and nation.', 4, 18, 'Main sanctuary', 'prayer'],
    ['baptism-service', 'Baptism Service', 'Celebrate with those who are publicly declaring their faith in Christ.', 16, 10, 'Church compound', null],
    ['children-holiday-club', 'Children’s Holiday Club', 'Games, songs and Bible stories for children aged 5–12.', 23, 9, 'Children’s hall', 'children'],
    ['community-outreach', 'Community Outreach Day', 'Serving our neighbours with food packages, health checks and prayer.', 30, 8, 'Meeting point: church gate', 'evangelism'],
    ['thanksgiving-service', 'Thanksgiving Service', 'Giving thanks for God’s faithfulness over the past year.', -10, 10, 'Main sanctuary', null],
  ] as const;
  for (const [slug, title, summary, inDays, hour, location, ministry] of events) {
    await prisma.event.upsert({
      where: { slug: `sample-${slug}` },
      update: {},
      create: {
        slug: `sample-${slug}`, title, summary, description: `${summary}\n\nEveryone is welcome. Bring a friend!`,
        startsAt: at(inDays, hour), endsAt: at(inDays, hour + 3), location, status: 'PUBLISHED',
        ministryId: ministry ? ministryIds[ministry] : null, featured: slug === 'youth-conference',
      },
    });
  }

  // News --------------------------------------------------------------------------------------------
  const categories = Object.fromEntries((await prisma.category.findMany()).map((c) => [c.slug, c.id]));
  const news = [
    ['new-members-class', 'New members class begins next month', 'If you would like to become a member, join our four-week class on Sunday afternoons.', 'announcements', 2],
    ['outreach-report', 'Outreach day reached 300 families', 'Thank you to every volunteer who served at our community outreach day.', 'outreach-stories', 6],
    ['christmas-services', 'Christmas service times', 'Join us as we celebrate the birth of our Saviour. Services in all three languages.', 'announcements', 1],
    ['testimony-healing', '“God carried our family”', 'A member shares how the church family walked with them through a difficult year.', 'testimonies', 12],
  ] as const;
  for (const [slug, title, excerpt, cat, daysAgo] of news) {
    await prisma.newsPost.upsert({
      where: { slug: `sample-${slug}` },
      update: {},
      create: {
        slug: `sample-${slug}`, title, excerpt, categoryId: categories[cat] ?? null, status: 'PUBLISHED', publishAt: at(-daysAgo, 9),
        body: `${excerpt}\n\nThis is sample text for testing the website. Replace it with real news before launch.\n\nFor more information, contact the church office.`,
      },
    });
  }

  // Giving ------------------------------------------------------------------------------------------
  const building = await prisma.campaign.upsert({
    where: { slug: 'sample-building-fund' },
    update: {},
    create: {
      slug: 'sample-building-fund', title: 'Sanctuary Building Fund', summary: 'Help us complete a larger sanctuary for our growing congregation.',
      description: 'Our congregation has outgrown its current hall. Every gift brings us closer to a sanctuary where more people can worship together.',
      goalAmount: 2_500_000, currency: 'ETB', endsAt: at(120), status: 'PUBLISHED', featured: true,
      bankInstructions: 'Sample only — real bank details go here. Never put real account numbers in test data.',
    },
  });
  const outreach = await prisma.campaign.upsert({
    where: { slug: 'sample-holiday-outreach' },
    update: {},
    create: {
      slug: 'sample-holiday-outreach', title: 'Holiday Food Packages', summary: 'Provide food packages for families in need in our neighbourhood.',
      description: 'Each package feeds a family of five for a week during the holidays.', goalAmount: 150_000, currency: 'ETB', endsAt: at(25),
      status: 'PUBLISHED', featured: true,
    },
  });
  const gifts = [
    [building.id, 50_000, 'BANK_TRANSFER', 'COMPLETED', 'Donor One (sample)', 20],
    [building.id, 12_500, 'CASH', 'COMPLETED', null, 14],
    [building.id, 100_000, 'BANK_TRANSFER', 'COMPLETED', 'Donor Two (sample)', 9],
    [outreach.id, 5_000, 'CASH', 'COMPLETED', 'Donor Three (sample)', 5],
    [outreach.id, 20_000, 'BANK_TRANSFER', 'COMPLETED', null, 3],
    [null, 3_000, 'BANK_TRANSFER', 'PENDING', 'Donor Four (sample)', 1],
  ] as const;
  for (const [i, [campaignId, amount, method, status, donorName, daysAgo]] of gifts.entries()) {
    const txRef = `SAMPLE-${String(i + 1).padStart(4, '0')}`;
    await prisma.donation.upsert({
      where: { txRef },
      update: {},
      create: {
        txRef, campaignId, amount: seal(amount), currency: 'ETB', method, status, provider: 'manual', donorName: donorName && seal(donorName), anonymous: !donorName,
        completedAt: status === 'COMPLETED' ? at(-daysAgo) : null, createdAt: at(-daysAgo), note: seal('Sample gift'),
        receiptNumber: status === 'COMPLETED' ? `SAMPLE-R-${String(i + 1).padStart(4, '0')}` : null,
      },
    });
  }

  // Requests (contact / prayer / volunteer) — messages are encrypted like real ones ----------------------
  if (!(await sampleRequestIds()).length) {
    const requests = [
      ['CONTACT', 'Visitor (sample)', 'visitor@sample.example.org', 'Service times', 'Hello, is there an English service I can attend with my family this Sunday?', 'NEW', 1],
      ['PRAYER', 'Member (sample)', 'member@sample.example.org', null, 'Please pray for my mother who is in hospital, that she recovers well.', 'IN_PROGRESS', 2],
      ['VOLUNTEER', 'Volunteer (sample)', 'volunteer@sample.example.org', null, 'I would like to help with the children’s ministry on Sundays. I have experience teaching.', 'NEW', 3],
      ['PRAYER', null, 'anonymous@sample.example.org', null, 'Please pray for wisdom as I look for work.', 'FOLLOWED_UP', 6],
    ] as const;
    for (const [type, name, email, subject, message, status, daysAgo] of requests) {
      await prisma.submission.create({
        data: { type, name: name && seal(name), email: seal(email), subject: subject && seal(subject), messageEnc: encrypt(message), consent: true, status, createdAt: at(-daysAgo, 14) },
      });
    }
  }

  // Test accounts, one per role ------------------------------------------------------------------------
  const password = process.env.SEED_DEMO_PASSWORD;
  if (password && password.length >= 12) {
    const hash = await bcrypt.hash(password, 12);
    for (const u of SAMPLE_USERS) {
      await prisma.user.upsert({ where: { emailHash: emailHash(u.email) }, update: {}, create: { ...sealFields(u, 'name', 'email'), emailHash: emailHash(u.email), passwordHash: hash } });
    }
    console.log(`Test accounts (password from SEED_DEMO_PASSWORD): ${SAMPLE_USERS.map((u) => u.email).join(', ')}`);
  } else {
    console.log('SEED_DEMO_PASSWORD not set (12+ characters): skipped the test accounts.');
  }

  console.log('Sample content is ready. Remove it before launch with: npm run prisma:seed:demo -- --remove');
}

(process.argv.includes('--remove') ? remove() : main())
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
