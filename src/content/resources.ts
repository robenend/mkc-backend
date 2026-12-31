import { findPeopleByPhone, normalizePhone } from '../common/phone';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { optDate, optEmail, optId, optNumber, optText, optUrl, reqText } from '../common/validation';
import { ResourceConfig } from './resource.controller';
import { LANGUAGE_CODES } from '../settings/settings';

const status = z.enum(['DRAFT', 'IN_REVIEW', 'SCHEDULED', 'PUBLISHED', 'ARCHIVED']).default('DRAFT');

/** Fields shared by every publishable content type. */
const publishable = {
  status,
  publishAt: optDate(),
  featured: z.boolean().optional(),
  seoTitle: optText(70),
  seoDescription: optText(170),
};

const slug = optText(80);

function checkSchedule(input: Record<string, any>) {
  if (input.status === 'SCHEDULED' && !input.publishAt) {
    throw new BadRequestException('Choose a publish date for scheduled content');
  }
}

const relation = (field: string, key: string, mode: 'create' | 'update', input: Record<string, any>) => {
  if (!(key in input)) return;
  const value = input[key];
  delete input[key];
  if (value) input[field] = { connect: { id: value } };
  else if (mode === 'update') input[field] = { disconnect: true };
};

/** Prisma needs relation syntax when a model has other relation fields in the same write. */
const relations =
  (map: Record<string, string>) =>
  (input: Record<string, any>, mode: 'create' | 'update') => {
    for (const [key, field] of Object.entries(map)) relation(field, key, mode, input);
    return input;
  };

const scheduleEntry = z.object({ day: reqText(30), time: reqText(30), label: optText(100) });
const galleryEntry = z.object({ url: z.string().trim().min(1).max(1000), alt: z.string().trim().max(200).default('') });
const socialLinks = z.record(z.string().max(30), z.string().trim().url().max(500).or(z.literal(''))).default({});

export const RESOURCES: ResourceConfig[] = [
  {
    path: 'branches',
    resource: 'branches',
    model: 'branch',
    entity: 'Branch',
    slugFrom: 'name',
    branchScope: 'self',
    publishing: 'none',
    searchFields: ['name', 'city', 'region'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    sortable: ['name', 'city', 'enabled', 'sortOrder'],
    include: { _count: { select: { users: true, sermons: true, events: true, news: true } } },
    schema: z.object({
      name: reqText(120),
      slug,
      description: optText(400),
      about: optText(10000),
      bannerUrl: optUrl(),
      logoUrl: optUrl(),
      address: optText(300),
      city: optText(100),
      region: optText(100),
      latitude: optNumber(),
      longitude: optNumber(),
      phone: optText(50),
      email: optEmail(),
      serviceSchedule: z.array(scheduleEntry).max(30).default([]),
      socialLinks,
      gallery: z.array(galleryEntry).max(60).default([]),
      enabled: z.boolean().default(true),
      sortOrder: z.coerce.number().int().default(0),
    }),
    check: (input) => {
      for (const g of input.gallery ?? []) {
        if (!/^https?:\/\//i.test(g.url) && !g.url.startsWith('/')) throw new BadRequestException('Gallery images need a valid URL');
      }
    },
  },
  {
    path: 'staff',
    resource: 'staff',
    model: 'staffMember',
    entity: 'StaffMember',
    slugFrom: 'name',
    branchScope: 'field',
    publishing: 'boolean',
    searchFields: ['name', 'position'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    sortable: ['name', 'position', 'published', 'sortOrder', 'ministry.name', 'updatedAt'],
    include: { branch: { select: { id: true, name: true } }, ministry: { select: { id: true, name: true } } },
    schema: z.object({
      name: reqText(120),
      slug,
      position: reqText(120),
      bio: optText(5000),
      photoUrl: optUrl(),
      photoAlt: optText(200),
      email: optEmail(),
      phone: optText(50),
      showContact: z.boolean().default(false),
      branchId: optId(),
      ministryId: optId(),
      published: z.boolean().default(false),
      sortOrder: z.coerce.number().int().default(0),
    }),
    toData: relations({ branchId: 'branch', ministryId: 'ministry' }),
  },
  {
    path: 'ministries',
    resource: 'ministries',
    model: 'ministry',
    entity: 'Ministry',
    slugFrom: 'name',
    branchScope: 'none',
    publishing: 'status',
    searchFields: ['name', 'summary'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    sortable: ['name', 'status', 'sortOrder', 'updatedAt'],
    include: { branches: { select: { id: true, name: true } } },
    schema: z.object({
      name: reqText(120),
      slug,
      summary: optText(400),
      description: optText(20000),
      purpose: optText(4000),
      history: optText(8000),
      focusAreas: z
        .array(z.object({ title: z.string().trim().min(1).max(80), text: z.string().trim().max(400).default('') }))
        .max(8)
        .optional(),
      meets: optText(160),
      contactEmail: optEmail(),
      imageUrl: optUrl(),
      imageAlt: optText(200),
      branchIds: z.array(z.string().max(40)).max(500).optional(),
      sortOrder: z.coerce.number().int().default(0),
      ...publishable,
    }),
    check: checkSchedule,
    toData: (input, mode) => {
      if ('branchIds' in input) {
        const ids: string[] = input.branchIds ?? [];
        input.branches = mode === 'create' ? { connect: ids.map((id) => ({ id })) } : { set: ids.map((id) => ({ id })) };
        delete input.branchIds;
      }
      return input;
    },
  },
  {
    path: 'speakers',
    resource: 'taxonomy',
    model: 'speaker',
    entity: 'Speaker',
    slugFrom: 'name',
    branchScope: 'none',
    publishing: 'none',
    searchFields: ['name'],
    orderBy: { name: 'asc' },
    sortable: ['name', 'guest'],
    schema: z.object({
      name: reqText(120),
      slug,
      title: optText(120),
      guest: z.boolean().optional(),
      affiliation: optText(200),
      bio: optText(3000),
      photoUrl: optUrl(),
    }),
  },
  {
    path: 'sermon-categories',
    resource: 'taxonomy',
    model: 'sermonCategory',
    entity: 'SermonCategory',
    slugFrom: 'name',
    branchScope: 'none',
    publishing: 'none',
    searchFields: ['name'],
    orderBy: { name: 'asc' },
    sortable: ['name'],
    schema: z.object({ name: reqText(80), slug }),
  },
  {
    path: 'news-categories',
    resource: 'taxonomy',
    model: 'category',
    entity: 'Category',
    slugFrom: 'name',
    branchScope: 'none',
    publishing: 'none',
    searchFields: ['name'],
    orderBy: { name: 'asc' },
    sortable: ['name'],
    schema: z.object({ name: reqText(80), slug }),
  },
  {
    path: 'sermons',
    resource: 'sermons',
    model: 'sermon',
    entity: 'Sermon',
    slugFrom: 'title',
    branchScope: 'field',
    publishing: 'status',
    searchFields: ['title', 'scripture', 'description'],
    orderBy: { preachedOn: 'desc' },
    sortable: ['title', 'preachedOn', 'status', 'speaker.name', 'updatedAt'],
    include: {
      speaker: { select: { id: true, name: true, guest: true, affiliation: true } },
      category: { select: { id: true, name: true } },
      branch: { select: { id: true, name: true } },
    },
    schema: z.object({
      title: reqText(200),
      slug,
      speakerId: optId(),
      categoryId: optId(),
      branchId: optId(),
      ministryId: optId(),
      preachedOn: z.coerce.date(),
      scripture: optText(200),
      description: optText(5000),
      transcript: optText(200000),
      audioUrl: optUrl(),
      videoUrl: optUrl(),
      imageUrl: optUrl(),
      imageAlt: optText(200),
      ...publishable,
      showViews: z.boolean().optional(),
    }),
    check: checkSchedule,
    toData: relations({ speakerId: 'speaker', categoryId: 'category', branchId: 'branch', ministryId: 'ministry' }),
  },
  {
    path: 'events',
    resource: 'events',
    model: 'event',
    entity: 'Event',
    slugFrom: 'title',
    branchScope: 'field',
    publishing: 'status',
    searchFields: ['title', 'location', 'summary'],
    orderBy: { startsAt: 'desc' },
    sortable: ['title', 'startsAt', 'status', 'updatedAt'],
    include: { branch: { select: { id: true, name: true } }, ministry: { select: { id: true, name: true } } },
    schema: z.object({
      title: reqText(200),
      slug,
      summary: optText(400),
      description: optText(20000),
      startsAt: z.coerce.date(),
      endsAt: optDate(),
      location: optText(200),
      address: optText(300),
      imageUrl: optUrl(),
      imageAlt: optText(200),
      registrationUrl: optUrl(),
      contactEmail: optEmail(),
      contactPhone: optText(50),
      branchId: optId(),
      ministryId: optId(),
      cancelled: z.boolean().optional(),
      ...publishable,
      showViews: z.boolean().optional(),
    }),
    check: (input) => {
      checkSchedule(input);
      if (input.endsAt && input.startsAt && new Date(input.endsAt) < new Date(input.startsAt)) {
        throw new BadRequestException('The event cannot end before it starts');
      }
    },
    toData: relations({ branchId: 'branch', ministryId: 'ministry' }),
  },
  {
    path: 'news',
    resource: 'news',
    model: 'newsPost',
    entity: 'NewsPost',
    slugFrom: 'title',
    branchScope: 'field',
    publishing: 'status',
    searchFields: ['title', 'excerpt'],
    orderBy: [{ publishAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
    sortable: ['title', 'publishAt', 'status', 'category.name', 'updatedAt'],
    include: { category: { select: { id: true, name: true } }, branch: { select: { id: true, name: true } } },
    schema: z.object({
      title: reqText(200),
      slug,
      excerpt: optText(400),
      body: z.string().trim().min(1, 'Required').max(100000),
      imageUrl: optUrl(),
      imageAlt: optText(200),
      categoryId: optId(),
      branchId: optId(),
      ministryId: optId(),
      ...publishable,
      showViews: z.boolean().optional(),
    }),
    check: checkSchedule,
    toData: (input, mode) => {
      // News sorts by publish date, so stamp it when first published without one.
      if (input.status === 'PUBLISHED' && !input.publishAt && mode === 'create') input.publishAt = new Date();
      return relations({ categoryId: 'category', branchId: 'branch', ministryId: 'ministry' })(input, mode);
    },
  },
  {
    path: 'campaigns',
    resource: 'campaigns',
    model: 'campaign',
    entity: 'Campaign',
    slugFrom: 'title',
    branchScope: 'field',
    publishing: 'status',
    searchFields: ['title', 'summary'],
    orderBy: { createdAt: 'desc' },
    sortable: ['title', 'goalAmount', 'endsAt', 'status', 'updatedAt'],
    include: { branch: { select: { id: true, name: true } } },
    schema: z.object({
      title: reqText(200),
      slug,
      summary: optText(400),
      description: optText(20000),
      imageUrl: optUrl(),
      imageAlt: optText(200),
      goalAmount: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().positive().max(1e12).nullable()).optional(),
      currency: z.string().trim().length(3).toUpperCase().default('ETB'),
      startsAt: optDate(),
      endsAt: optDate(),
      bankInstructions: optText(5000),
      showProgress: z.boolean().default(true),
      allowOnline: z.boolean().default(true),
      branchId: optId(),
      status,
      publishAt: optDate(),
      featured: z.boolean().optional(),
    }),
    check: checkSchedule,
    toData: relations({ branchId: 'branch' }),
  },
  {
    path: 'people',
    resource: 'people',
    model: 'person',
    entity: 'Person',
    branchScope: 'none',
    publishing: 'none',
    searchFields: ['fullName', 'phone', 'telegramPhone', 'email', 'area'],
    filters: { stage: ['VISITOR', 'ATTENDER', 'NEW_BELIEVER', 'MEMBER', 'INACTIVE'], gender: ['MALE', 'FEMALE'] },
    orderBy: { fullName: 'asc' },
    sortable: ['fullName', 'stage', 'area', 'membershipDate', 'createdAt', 'updatedAt'],
    include: { _count: { select: { classes: true } } },
    schema: z.object({
      fullName: reqText(160),
      gender: z.enum(['MALE', 'FEMALE']).nullable().optional(),
      birthDate: optDate(),
      phone: optText(30),
      telegramPhone: optText(30),
      email: optEmail(),
      area: optText(120),
      address: optText(300),
      maritalStatus: optText(30),
      occupation: optText(120),
      photoUrl: optUrl(),
      stage: z.enum(['VISITOR', 'ATTENDER', 'NEW_BELIEVER', 'MEMBER', 'INACTIVE']).optional(),
      salvationDate: optDate(),
      baptized: z.boolean().optional(),
      baptismDate: optDate(),
      baptismChurch: optText(200),
      membershipDate: optDate(),
      previousChurch: optText(200),
      notes: optText(4000),
      consentContact: z.boolean().optional(),
      // Language for Telegram messages; empty uses the church default.
      language: z.preprocess((v) => (v === '' ? null : v), z.enum(LANGUAGE_CODES).nullable()).optional(),
    }),
    // One record per person: a phone number already in the register points to that person instead.
    checkAsync: async (input, { prisma, id }) => {
      // A Telegram account belongs to one person, so its number does too.
      const telegram = normalizePhone(input.telegramPhone);
      if (telegram) {
        const all = await prisma.person.findMany({ where: { telegramPhone: { not: null } }, select: { id: true, fullName: true, telegramPhone: true } });
        const owner = all.find((p) => p.id !== id && normalizePhone(p.telegramPhone) === telegram);
        const message = telegram.length < 7 ? 'Enter the full phone number' : owner ? `${owner.fullName} already uses this number for Telegram.` : null;
        if (message) throw new BadRequestException({ statusCode: 400, message: 'Validation failed', issues: [{ path: 'telegramPhone', message }] });
      }
      if (!input.phone) return;
      const other = (await findPeopleByPhone(prisma, input.phone, 5)).find((p) => p.id !== id);
      if (other) {
        throw new BadRequestException({
          statusCode: 400,
          message: 'Validation failed',
          issues: [{ path: 'phone', message: `${other.fullName} is already registered with this phone number. Search for them instead of adding them again.` }],
        });
      }
    },
  },
  {
    path: 'courses',
    resource: 'courses',
    model: 'course',
    entity: 'Course',
    slugFrom: 'name',
    branchScope: 'none',
    publishing: 'none',
    searchFields: ['name', 'description'],
    orderBy: { name: 'asc' },
    sortable: ['name', 'sessionCount', 'active', 'updatedAt'],
    include: { _count: { select: { classes: true } } },
    schema: z.object({
      name: reqText(120),
      slug,
      description: optText(4000),
      sessionCount: z.coerce.number().int().min(1).max(200).nullable().optional(),
      passCount: z.coerce.number().int().min(1).max(200).nullable().optional(),
      ethiopianTime: z.boolean().optional(),
      active: z.boolean().optional(),
    }),
    check: (input) => {
      if (input.sessionCount && input.passCount && input.passCount > input.sessionCount) {
        throw new BadRequestException('Sessions needed to complete cannot be more than the number of sessions');
      }
    },
  },
];
