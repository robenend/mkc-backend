import { z } from 'zod';
import { optEmail, optNumber, optText, optUrl, safeUrl } from '../common/validation';

const link = z.object({ label: z.string().trim().min(1).max(60), href: safeUrl });

/** Platforms the website has an icon for. "website" covers anything else. */
export const SOCIAL_PLATFORMS = [
  'facebook', 'youtube', 'telegram', 'instagram', 'tiktok', 'x', 'whatsapp', 'linkedin', 'spotify', 'website',
] as const;

/** Interface languages the website and management area are translated into. */
export const LANGUAGE_CODES = ['en', 'am', 'om'] as const;

const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #bf0a30')
  .optional()
  .or(z.literal('').transform(() => undefined));

/**
 * Site settings, stored as one JSON value per key. Every key is public (served to the
 * website) unless listed in PRIVATE_SETTINGS. Secrets never go here: use environment variables.
 */
export const SETTINGS_SCHEMAS = {
  organization: z.object({
    name: z.string().trim().max(150).default(''),
    shortName: optText(40),
    denomination: optText(200),
    tagline: optText(200),
    vision: optText(2000),
    mission: optText(2000),
    beliefs: z.array(z.string().trim().max(1000)).max(40).default([]),
    history: optText(30000),
    origins: optText(10000),
    leadershipStructure: optText(10000),
    address: optText(300),
    phone: optText(50),
    email: optEmail(),
    altPhone: optText(50),
    altEmail: optEmail(),
    poBox: optText(60),
    latitude: optNumber(),
    longitude: optNumber(),
    officeHours: optText(300),
    serviceTimes: z
      .array(z.object({ day: z.string().trim().max(40), time: z.string().trim().max(40), label: z.string().trim().max(120).default('') }))
      .max(20)
      .default([]),
    // The wider church this congregation belongs to, linked from the header and footer. Empty hides it.
    parentName: z.string().trim().max(150).default('Meserete Kristos Church'),
    parentUrl: z.union([safeUrl, z.literal('')]).default('https://mkc.et'),
  }),
  homepage: z.object({
    heroTitle: optText(150),
    heroSubtitle: optText(400),
    heroImageUrl: optUrl(),
    heroImageAlt: optText(200),
    // Scripture shown in the hero, like the head office site. Clear both to hide it.
    heroVerse: z.string().trim().max(300).nullable().default('For no one can lay any other foundation than that which has been laid, which is Jesus Christ.'),
    heroVerseRef: z.string().trim().max(60).nullable().default('1 Corinthians 3:11'),
    historySummary: optText(2000),
    aboutImageUrl: optUrl(),
    // Counters in the About section, e.g. { value: '500+', label: 'Members' }. Empty shows live counts.
    stats: z
      .array(z.object({ value: z.string().trim().min(1).max(20), label: z.string().trim().min(1).max(60) }))
      .max(4)
      .default([]),
    presidentName: optText(120),
    presidentTitle: optText(120),
    presidentPhotoUrl: optUrl(),
    presidentMessage: optText(10000),
    presidentVideoUrl: optUrl(),
    givingCallToAction: optText(400),
  }),
  navigation: z.object({ extraLinks: z.array(link).max(10).default([]) }),
  footer: z.object({
    text: optText(500),
    // Staff-defined link columns. With none, the website shows a default "Explore" column.
    columns: z
      .array(z.object({ title: z.string().trim().min(1).max(60), links: z.array(link).max(10).default([]) }))
      .max(3)
      .default([]),
  }),
  social: z.object({
    links: z
      .array(z.object({ platform: z.enum(SOCIAL_PLATFORMS), href: safeUrl, label: optText(60) }))
      .max(12)
      .default([]),
  }),
  privacy: z.object({ policy: optText(50000), lastUpdated: optText(40) }),
  giving: z.object({ instructions: optText(5000), defaultCurrency: z.string().length(3).default('ETB') }),
  // Interface languages. Each church picks the languages it offers and the one new visitors see first.
  localization: z
    .object({
      defaultLanguage: z.enum(LANGUAGE_CODES).default('en'),
      languages: z.array(z.enum(LANGUAGE_CODES)).min(1, 'Offer at least one language').max(LANGUAGE_CODES.length).default([...LANGUAGE_CODES]),
    })
    .refine((v) => v.languages.includes(v.defaultLanguage), { message: 'The default language must be one of the languages offered', path: ['defaultLanguage'] }),
  theme: z.object({
    primaryColor: hexColor,
    secondaryColor: hexColor,
    logoUrl: optUrl(),
    // Version of the logo for dark backgrounds (footer).
    logoLightUrl: optUrl(),
  }),
} as const;

export type SettingKey = keyof typeof SETTINGS_SCHEMAS;
export const SETTING_KEYS = Object.keys(SETTINGS_SCHEMAS) as SettingKey[];
export const PRIVATE_SETTINGS: SettingKey[] = [];
