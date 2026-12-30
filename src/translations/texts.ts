import { Prisma } from '@prisma/client';
import { lookupHash } from '../common/field-encryption';

/**
 * The texts of each kind of record that can be shown in another language.
 *  - `*` stands for each item of a list: "focusAreas.*.title".
 *  - `#` stands for each entry of an object kept by id: "items.#.title". It stays with its id when moved.
 *  - `!` marks facts (places, meeting times). When the original changes, visitors see the original until the
 *    translation is updated. Other texts keep the older translation, and staff see "needs updating".
 *
 * Bank and giving instructions are left out on purpose: an old translation must never show a wrong account.
 */
export const TEXTS: Record<string, readonly string[]> = {
  Sermon: ['title', 'scripture!', 'description', 'transcript', 'imageAlt', 'seoTitle', 'seoDescription'],
  Event: ['title', 'summary', 'description', 'location!', 'address!', 'imageAlt', 'seoTitle', 'seoDescription'],
  NewsPost: ['title', 'excerpt', 'body', 'imageAlt', 'seoTitle', 'seoDescription'],
  Ministry: ['name', 'summary', 'description', 'focusAreas.*.title', 'focusAreas.*.text', 'purpose', 'history', 'meets!', 'imageAlt', 'seoTitle', 'seoDescription'],
  Campaign: ['title', 'summary', 'description', 'imageAlt'],
  StaffMember: ['name', 'position', 'bio', 'photoAlt'],
  Speaker: ['name', 'title', 'affiliation', 'bio'],
  SermonCategory: ['name'],
  Category: ['name'],
  Branch: ['name', 'description', 'about', 'address!', 'city', 'region'],
  // Self-paced classes, arranged by studyTexts() in study/study.service.ts.
  StudyClass: [
    'title', 'description', 'weeks.#.title', 'weeks.#.summary', 'items.#.title', 'items.#.passage!', 'items.#.body',
    'questions.#.text!', 'questions.#.options.*', 'questions.#.explanation!',
  ],
  // Settings are keyed "Setting:<group>".
  'Setting:organization': [
    'name', 'shortName', 'denomination', 'tagline', 'vision', 'mission', 'beliefs.*', 'origins', 'history', 'leadershipStructure',
    'serviceTimes.*.label', 'parentName', 'address!', 'officeHours!',
  ],
  'Setting:homepage': [
    'heroTitle', 'heroSubtitle', 'heroImageAlt', 'heroVerse', 'heroVerseRef', 'historySummary', 'stats.*.label',
    'presidentName', 'presidentTitle', 'presidentMessage', 'givingCallToAction',
  ],
  'Setting:navigation': ['extraLinks.*.label'],
  'Setting:footer': ['text', 'columns.*.title', 'columns.*.links.*.label'],
  'Setting:privacy': ['policy', 'lastUpdated'],
};

type Json = Record<string, any>;
/** Stored translation: text by path ("focusAreas.0.title"), and a fingerprint of the original each was made from. */
export interface StoredTexts { fields: Record<string, string>; source: Record<string, string> }

export const fingerprint = (text: string) => lookupHash('Translation', text).slice(0, 24);

export interface Leaf { path: string; text: string; strict: boolean; set: (v: string) => void }

/** Every non-empty translatable text present in a record. */
export function leaves(entity: string, record: Json): Leaf[] {
  const out: Leaf[] = [];
  for (const pattern of TEXTS[entity] ?? []) {
    const parts = pattern.replace('!', '').split('.');
    // List items can be added, removed and moved, so an item's translation only counts while its original matches.
    const strict = pattern.endsWith('!') || parts.includes('*');
    const walk = (node: any, i: number, path: string[]) => {
      if (node === null || typeof node !== 'object') return;
      const keys = parts[i] === '*' ? (Array.isArray(node) ? node.map((_, n) => n) : []) : parts[i] === '#' ? Object.keys(node) : [parts[i]];
      for (const key of keys) {
        const at = [...path, String(key)];
        const value = node[key];
        if (i < parts.length - 1) walk(value, i + 1, at);
        else if (typeof value === 'string' && value.trim()) out.push({ path: at.join('.'), text: value, strict, set: (v) => { node[key] = v; } });
      }
    };
    walk(record, 0, []);
  }
  return out;
}

/** Puts translated texts into a record, in place. */
export function applyTexts(entity: string, record: Json, stored: StoredTexts) {
  for (const leaf of leaves(entity, record)) {
    const text = stored.fields[leaf.path];
    if (!text || (leaf.strict && stored.source[leaf.path] !== fingerprint(leaf.text))) continue;
    leaf.set(text);
  }
}

/** Translated texts whose original has changed since. */
export function outdated(entity: string, record: Json, stored: StoredTexts): string[] {
  return leaves(entity, record).filter((l) => stored.fields[l.path] && stored.source[l.path] !== fingerprint(l.text)).map((l) => l.path);
}

/**
 * The texts to store when staff save. Marking a translation as checked confirms all of it against the
 * current original; saving a draft confirms only the texts that were changed.
 */
export function mergeTexts(entity: string, record: Json, input: Record<string, string>, before: StoredTexts | null, checked: boolean): StoredTexts {
  const out: StoredTexts = { fields: {}, source: {} };
  for (const { path, text } of leaves(entity, record)) {
    const value = input[path]?.trim();
    if (!value) continue;
    out.fields[path] = value;
    const same = before?.fields[path] === value;
    out.source[path] = same && !checked ? before!.source[path] : fingerprint(text);
  }
  return out;
}

/** Relations of each model, to translate e.g. a sermon's category along with the sermon. */
const RELATIONS = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [m.name, m.fields.filter((f) => f.kind === 'object').map((f) => [f.name, f.type] as const)]),
);

/** Every translatable record (with an id) inside a query result, including related records. */
export function collectRecords(entity: string, value: unknown, out = new Map<Json, string>()): Map<Json, string> {
  if (Array.isArray(value)) value.forEach((v) => collectRecords(entity, v, out));
  else if (value && typeof value === 'object' && !out.has(value)) {
    const row = value as Json;
    if (TEXTS[entity] && typeof row.id === 'string') out.set(row, entity);
    for (const [field, related] of RELATIONS.get(entity) ?? []) if (row[field]) collectRecords(related, row[field], out);
  }
  return out;
}
