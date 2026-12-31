import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { BibleLang, parseReadings, pick, Reading, readingTitle, ReadVerse, refOf, Verse } from './bible';

/**
 * The Bible in each language, from the Free Use Bible API (bible.helloao.org: no key, no limits). Only the book and
 * chapter are sent, and only when staff open a class's readings: students read the church's own checked copy. The notices must stay with the text: the Amharic one is a
 * condition of its use, which is for non-commercial work only, and the Oromo one of its licence (CC BY-SA 4.0).
 * Another Oromo edition there, gaz_oocs, is worded for Muslim readers; do not use it here.
 */
const SOURCES: Record<BibleLang, { id: string; name: string; notice: string }> = {
  am: { id: 'amh_amh', name: 'መጽሐፍ ቅዱስ (1954 ዓ.ም.)', notice: 'Revised Amharic Bible in XML (2003). Printed version by United Bible Societies (C)1962. E-Text in transliterated ASCII format by Lapsley/Brooks Foundation 1994. Unicode UTF-8 transformation and XML-tagging by Dirk Röckmann 2003 (www.nt-text.net). With kind permission of the Bible Society of Ethiopia.' },
  om: { id: 'gaz_bib', name: 'Hiikkaa Ammayyaa Banamaa Haaraa, Loqoda Dhi’aa', notice: 'Biblica® Open New Oromo Contemporary Version™, Western. Copyright © 2022 by Biblica, Inc. CC BY-SA 4.0 (creativecommons.org/licenses/by-sa/4.0).' },
  en: { id: 'ENGWEBP', name: 'World English Bible', notice: 'Public domain.' },
};
const BASE = 'https://bible.helloao.org/api';
const TIMEOUT_MS = 8000;
/** Chapters kept in memory; each is a few kilobytes. */
const KEEP = 100;

const LANGS = ['am', 'om', 'en'] as const;
interface Part { title: string; verses: ReadVerse[] }
/** The different readings among these, by how they are stored. */
const refsOf = (passages: (string | null)[]) => new Map(passages.flatMap((p) => { const r = parseReadings(p); return r ? [[refOf(r), r] as const] : []; }));

type Piece = string | { text?: string };

@Injectable()
export class BibleService {
  private readonly log = new Logger('Bible');
  private readonly chapters = new Map<string, Promise<Verse[]>>();

  constructor(private readonly prisma: PrismaService) {}

  /** Checked verses a student may read, or null. Never asks the outside service. */
  async checked(passage: string | null, lang: BibleLang) {
    const readings = parseReadings(passage);
    if (!readings) return null;
    const row = await this.prisma.biblePassage.findFirst({ where: { lang, ref: refOf(readings), checkedAt: { not: null } }, select: { parts: true } });
    return row && { parts: row.parts as unknown as Part[], name: SOURCES[lang].name, notice: SOURCES[lang].notice };
  }

  /** How many saved or still unsaved texts of these readings nobody has checked, in any language. */
  async unchecked(passages: (string | null)[]): Promise<number> {
    const refs = refsOf(passages);
    if (!refs.size) return 0;
    return refs.size * LANGS.length - (await this.prisma.biblePassage.count({ where: { ref: { in: [...refs.keys()] }, checkedAt: { not: null } } }));
  }

  /** The texts of these readings for someone to check. Any not saved yet are fetched and saved first. */
  async review(passages: (string | null)[]) {
    const refs = refsOf(passages);
    const where = { ref: { in: [...refs.keys()] } };
    const had = new Set((await this.prisma.biblePassage.findMany({ where, select: { lang: true, ref: true } })).map((p) => `${p.lang} ${p.ref}`));
    const wanted = LANGS.flatMap((lang) => [...refs].filter(([ref]) => !had.has(`${lang} ${ref}`)).map(([ref, readings]) => ({ lang, ref, readings })));
    // A few at a time, to go easy on a free service.
    for (let i = 0; i < wanted.length; i += 12) {
      const got = await Promise.all(wanted.slice(i, i + 12).map(async ({ lang, ref, readings }) => { const parts = await this.fetchParts(readings, lang); return parts && { lang, ref, parts: parts as unknown as Prisma.InputJsonValue }; }));
      await this.prisma.biblePassage.createMany({ data: got.filter((g) => g !== null), skipDuplicates: true });
    }
    const rows = await this.prisma.biblePassage.findMany({ where, select: { id: true, lang: true, ref: true, parts: true, checkedAt: true } });
    return {
      sources: LANGS.map((lang) => ({ lang, name: SOURCES[lang].name, notice: SOURCES[lang].notice })),
      // Texts that could not be fetched are left out of `texts`; opening the page again tries once more.
      readings: [...refs].map(([ref, readings]) => ({ ref, title: readings.map((r) => readingTitle(r, 'en')).join('; '), texts: LANGS.flatMap((lang) => rows.filter((r) => r.ref === ref && r.lang === lang)) })),
    };
  }

  /** Shows texts to students, or hides them again. Only for the readings given, so a leader stays within their class. */
  async setChecked(passages: (string | null)[], ids: string[], userId: string | null) {
    const { count } = await this.prisma.biblePassage.updateMany({ where: { id: { in: ids }, ref: { in: [...refsOf(passages).keys()] } }, data: userId ? { checkedAt: new Date(), checkedById: userId } : { checkedAt: null, checkedById: null } });
    return count;
  }

  private async fetchParts(readings: Reading[], lang: BibleLang): Promise<Part[] | null> {
    try {
      const parts = await Promise.all(readings.map(async (r) => ({ title: readingTitle(r, lang), verses: pick(await this.chapter(SOURCES[lang].id, r.book, r.chapter), r.from, r.to) })));
      if (parts.some((p) => !p.verses.length)) throw new Error(`no verses for ${refOf(readings)}`);
      return parts;
    } catch (e) {
      this.log.warn(`Bible text not loaded (${lang}): ${(e as Error).message}`);
      return null;
    }
  }

  /** One chapter. Readings from the same chapter share one request, and a failed one is not kept. */
  private chapter(translation: string, book: string, chapter: number): Promise<Verse[]> {
    const key = `${translation}/${book}/${chapter}`;
    const had = this.chapters.get(key);
    if (had) return had;
    const loading = this.fetchChapter(key);
    this.chapters.set(key, loading);
    if (this.chapters.size > KEEP) this.chapters.delete(this.chapters.keys().next().value!);
    loading.catch(() => this.chapters.delete(key));
    return loading;
  }

  private async fetchChapter(key: string): Promise<Verse[]> {
    const res = await fetch(`${BASE}/${key}.json`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${key}: ${res.status}`);
    const body = (await res.json()) as { chapter: { content: { type: string; number?: number; content?: Piece[] }[] } };
    return body.chapter.content.filter((c) => c.type === 'verse').map((c) => ({ n: c.number!, text: verseText(c.content ?? []) }));
  }
}

/** Plain words: without footnote marks, and without the "፤" the Amharic text has before many verses. */
export const verseText = (content: Piece[]) => content.map((p) => (typeof p === 'string' ? p : p.text ?? '')).filter(Boolean).join(' ').replace(/^[\s፤]+/, '').replace(/\s+/g, ' ').trim();
