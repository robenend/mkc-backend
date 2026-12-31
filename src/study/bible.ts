/**
 * Bible readings such as "2 Timothy 3:15-17", "ዮሐንስ 14:16-17፣ 26" or "Uumama 1:26-27; Roomaa 5:12": finds the book,
 * chapter and verses, whichever of the three languages it is written in. No network here (see bible.service.ts).
 */
export type BibleLang = 'en' | 'am' | 'om';

/** Code, chapters, name in English, Amharic and Afaan Oromoo, and other ways people write it. */
type Row = [id: string, chapters: number, en: string, am: string, om: string, also?: string];
const BOOKS: Row[] = [
  ['GEN', 50, 'Genesis', 'ዘፍጥረት', 'Uumama'],
  ['EXO', 40, 'Exodus', 'ዘጸአት', 'Ba’uu', 'ex'],
  ['LEV', 27, 'Leviticus', 'ዘሌዋውያን', 'Lewwota'],
  ['NUM', 36, 'Numbers', 'ዘኍልቍ', 'Lakkoobsa', 'ዘኁልቁ|ዘኍልቁ'],
  ['DEU', 34, 'Deuteronomy', 'ዘዳግም', 'Keessa Deebii', 'dt'],
  ['JOS', 24, 'Joshua', 'ኢያሱ', 'Iyyaasuu', 'ኢያሱ ወልደ ነዌ|Yushu’aa'],
  ['JDG', 21, 'Judges', 'መሳፍንት', 'Abbootii Murtii', 'መሣፍንት'],
  ['RUT', 4, 'Ruth', 'ሩት', 'Ruut'],
  ['1SA', 31, '1 Samuel', '1 ሳሙኤል', '1 Saamu’eel'],
  ['2SA', 24, '2 Samuel', '2 ሳሙኤል', '2 Saamu’eel'],
  ['1KI', 22, '1 Kings', '1 ነገሥት', '1 Mootota'],
  ['2KI', 25, '2 Kings', '2 ነገሥት', '2 Mootota'],
  ['1CH', 29, '1 Chronicles', '1 ዜና መዋዕል', '1 Seenaa'],
  ['2CH', 36, '2 Chronicles', '2 ዜና መዋዕል', '2 Seenaa'],
  ['EZR', 10, 'Ezra', 'ዕዝራ', 'Izraa'],
  ['NEH', 13, 'Nehemiah', 'ነህምያ', 'Nahimiyaa'],
  ['EST', 10, 'Esther', 'አስቴር', 'Asteer'],
  ['JOB', 42, 'Job', 'ኢዮብ', 'Iyyoob', 'Ayyuub'],
  ['PSA', 150, 'Psalms', 'መዝሙር', 'Faarfannaa', 'psalm|ps|መዝሙረ ዳዊት|መዝሙራት|Zabuuriiwwan'],
  ['PRO', 31, 'Proverbs', 'ምሳሌ', 'Fakkeenya', 'prov|መጽሐፈ ምሳሌ'],
  ['ECC', 12, 'Ecclesiastes', 'መክብብ', 'Lallaba'],
  ['SNG', 8, 'Song of Solomon', 'መኃልየ መኃልይ', 'Weedduu', 'song of songs|song|መኃልየ መኃልይ ዘሰሎሞን|መኃልይ'],
  ['ISA', 66, 'Isaiah', 'ኢሳይያስ', 'Isaayyaas'],
  ['JER', 52, 'Jeremiah', 'ኤርምያስ', 'Ermiyaas'],
  ['LAM', 5, 'Lamentations', 'ሰቆቃወ ኤርምያስ', 'Faaruu', 'ሰቆቃው ኤርምያስ|ሰቆቃወ'],
  ['EZK', 48, 'Ezekiel', 'ሕዝቅኤል', 'Hisqi’eel', 'ezek'],
  ['DAN', 12, 'Daniel', 'ዳንኤል', 'Daani’el'],
  ['HOS', 14, 'Hosea', 'ሆሴዕ', 'Hoose’aa'],
  ['JOL', 3, 'Joel', 'ኢዮኤል', 'Yoo’eel'],
  ['AMO', 9, 'Amos', 'አሞጽ', 'Amoos'],
  ['OBA', 1, 'Obadiah', 'አብድዩ', 'Obaadiyaa'],
  ['JON', 4, 'Jonah', 'ዮናስ', 'Yoonaas', 'Yuunuus'],
  ['MIC', 7, 'Micah', 'ሚክያስ', 'Miikiyaas'],
  ['NAM', 3, 'Nahum', 'ናሆም', 'Naahoom', 'ናሖም'],
  ['HAB', 3, 'Habakkuk', 'ዕንባቆም', 'Anbaaqoom', 'እንባቆም'],
  ['ZEP', 3, 'Zephaniah', 'ሶፎንያስ', 'Sefaaniyaa'],
  ['HAG', 2, 'Haggai', 'ሐጌ', 'Haagee'],
  ['ZEC', 14, 'Zechariah', 'ዘካርያስ', 'Zakkaariyaas', 'Zakariyaa'],
  ['MAL', 4, 'Malachi', 'ሚልክያስ', 'Miilkiyaas', 'ሚልክያ'],
  ['MAT', 28, 'Matthew', 'ማቴዎስ', 'Maatewos', 'mt'],
  ['MRK', 16, 'Mark', 'ማርቆስ', 'Maarqos', 'mk'],
  ['LUK', 24, 'Luke', 'ሉቃስ', 'Luqaas', 'lk'],
  ['JHN', 21, 'John', 'ዮሐንስ', 'Yohannis', 'jn'],
  ['ACT', 28, 'Acts', 'የሐዋርያት ሥራ', 'Hojii', 'ሐዋርያት ሥራ|የሐዋርያት|ሐዋርያት|Hojii Ergamootaa'],
  ['ROM', 16, 'Romans', 'ሮሜ', 'Roomaa', 'rom'],
  ['1CO', 16, '1 Corinthians', '1 ቆሮንቶስ', '1 Qorontos'],
  ['2CO', 13, '2 Corinthians', '2 ቆሮንቶስ', '2 Qorontos'],
  ['GAL', 6, 'Galatians', 'ገላትያ', 'Galaatiyaa'],
  ['EPH', 6, 'Ephesians', 'ኤፌሶን', 'Efesoon'],
  ['PHP', 4, 'Philippians', 'ፊልጵስዩስ', 'Fiiliphisiyuus', 'phil|ፊልጵስዮስ'],
  ['COL', 4, 'Colossians', 'ቈላስይስ', 'Qolosaayis', 'ቆላስይስ|ቆላስያስ'],
  ['1TH', 5, '1 Thessalonians', '1 ተሰሎንቄ', '1 Tasaloniiqee'],
  ['2TH', 3, '2 Thessalonians', '2 ተሰሎንቄ', '2 Tasaloniiqee'],
  ['1TI', 6, '1 Timothy', '1 ጢሞቴዎስ', '1 Xiimotewos'],
  ['2TI', 4, '2 Timothy', '2 ጢሞቴዎስ', '2 Xiimotewos'],
  ['TIT', 3, 'Titus', 'ቲቶ', 'Tiitoo'],
  ['PHM', 1, 'Philemon', 'ፊልሞና', 'Fiilmoonaa', 'philem'],
  ['HEB', 13, 'Hebrews', 'ዕብራውያን', 'Ibroota'],
  ['JAS', 5, 'James', 'ያዕቆብ', 'Yaaqoob', 'jas|Yaa’ikuub'],
  ['1PE', 5, '1 Peter', '1 ጴጥሮስ', '1 Phexros'],
  ['2PE', 3, '2 Peter', '2 ጴጥሮስ', '2 Phexros'],
  ['1JN', 5, '1 John', '1 ዮሐንስ', '1 Yohannis'],
  ['2JN', 1, '2 John', '2 ዮሐንስ', '2 Yohannis'],
  ['3JN', 1, '3 John', '3 ዮሐንስ', '3 Yohannis'],
  ['JUD', 1, 'Jude', 'ይሁዳ', 'Yihuudaa'],
  ['REV', 22, 'Revelation', 'ራእይ', 'Mul’ata', 'rev|revelations|የዮሐንስ ራእይ|ዮሐንስ ራእይ|ራዕይ|የዮሐንስ ራዕይ'],
];
const NAME_AT = { en: 2, am: 3, om: 4 } as const;

/** Letters that sound the same, long vowels, apostrophes and spaces are written in different ways, so they don't count. */
const SAME = new Map([...'ሐሑሒሓሔሕሖኀኁኂኃኄኅኆሠሡሢሣሤሥሦዐዑዒዓዔዕዖፀፁፂፃፄፅፆሃአቈኍቍ'].map((c, i) => [c, [...'ሀሁሂሀሄህሆሀሁሂሀሄህሆሰሱሲሳሴስሶአኡኢአኤእኦጸጹጺጻጼጽጾሀአቆሁቁ'][i]]));
const fold = (s: string) => [...s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\d]/gu, '')].map((c) => SAME.get(c) ?? c).join('').replace(/([a-z])\1+/g, '$1');
/** "ወደ ሮሜ ሰዎች", "የማርቆስ ወንጌል" and "ትንቢተ ኢሳይያስ" are the full titles of books people mostly call by one name. */
const plain = (s: string) => {
  const short = s.replace(/^(ወደ|ኦሪት|መጽሐፈ|ትንቢተ)\s+/, '').replace(/\s+ሰዎች$/, '');
  return /\s(ወንጌል|መልእክት)$/.test(short) ? short.replace(/^የ/, '').replace(/\s\S+$/, '') : short;
};
const NAMES = new Map<string, Row>();
for (const row of BOOKS) for (const name of [row[2], row[3], row[4], ...(row[5]?.split('|') ?? [])]) if (!NAMES.has(fold(name))) NAMES.set(fold(name), row);

function findBook(number: string, name: string): Row | null {
  const key = number + fold(plain(name.trim().replace(/\.$/, '')));
  const exact = NAMES.get(key);
  if (exact) return exact;
  // A shortened name ("Matt", "1 Cor") counts when only one book begins that way.
  if (key.length < number.length + 3) return null;
  const found = new Set([...NAMES].filter(([k]) => k.startsWith(key)).map(([, row]) => row));
  return found.size === 1 ? [...found][0] : null;
}

/** Verses `from` to `to` of one chapter; without them, the whole chapter. */
export interface Reading { book: string; chapter: number; from: number; to: number }
const END = 999;
const MAX_CHAPTERS = 6;

/** The readings in a reference, or null when any part of it is not understood. */
export function parseReadings(text: string | null | undefined): Reading[] | null {
  const out: Reading[] = [];
  let book: Row | null = null;
  for (const part of (text ?? '').split(/[;；፤\n]/).map((p) => p.trim()).filter(Boolean)) {
    const m = part.match(/^(?:([123])\s*(?:ኛ|st|nd|rd)?\s*(?=\p{L}))?([^\d]*)(\d[\d\s:.,፣፥፡–—-]*)$/u);
    if (!m) return null;
    if (m[2].trim()) book = findBook(m[1] ?? '', m[2]);
    if (!book) return null;
    const [id, chapters] = book;
    let chapter = 0;
    for (const piece of m[3].split(/[,፣]/).map((p) => p.replace(/\s+/g, '')).filter(Boolean)) {
      const r = piece.match(/^(?:(\d+)[:.፥፡])?(\d+)(?:[–—-](?:(\d+)[:.፥፡])?(\d+))?$/);
      if (!r) return null;
      const [, c1, a, c2, b] = r;
      let from = { c: Number(c1 ?? chapter), v: Number(a) };
      let to = { c: Number(c2 ?? c1 ?? chapter), v: Number(b ?? a) };
      if (!c1 && !chapter) {
        // No verses: "Mark 1" and "Mark 1-2" are chapters, but "Jude 3" is a verse, as Jude has only one chapter.
        if (chapters === 1) { from = { c: 1, v: Number(a) }; to = { c: 1, v: Number(b ?? a) }; }
        else { from = { c: Number(a), v: 1 }; to = c2 ? { c: Number(c2), v: Number(b) } : { c: Number(b ?? a), v: END }; }
      }
      if (from.c < 1 || to.c > chapters || to.c < from.c || from.v < 1 || (to.c === from.c && to.v < from.v)) return null;
      for (let c = from.c; c <= to.c; c++) out.push({ book: id, chapter: c, from: c === from.c ? from.v : 1, to: c === to.c ? to.v : END });
      if (out.length > 20) return null;
      if (to.v !== END) chapter = to.c;
    }
  }
  return out.length && new Set(out.map((r) => r.book + r.chapter)).size <= MAX_CHAPTERS ? out : null;
}

export interface Verse { n: number; text: string }
/** `n` is "16" or, where the translation joins verses, "16–17". */
export interface ReadVerse { n: string; text: string }

/**
 * The wanted verses. The Amharic Bible joins some verses: the earlier numbers are empty and the last has all the text,
 * so a reading that touches any of them gets the whole joined verse.
 */
export function pick(verses: Verse[], from: number, to: number): ReadVerse[] {
  const out: ReadVerse[] = [];
  let first: number | null = null;
  for (const { n, text } of verses) {
    first ??= n;
    if (!/\p{L}/u.test(text)) continue;
    if (n >= from && first <= to) out.push({ n: first === n ? `${n}` : `${first}–${n}`, text });
    first = null;
  }
  return out;
}

/** The same for a reading in every language and spelling: how its text is stored. */
export const refOf = (readings: Reading[]) => readings.map((r) => `${r.book} ${r.chapter}:${r.from}-${r.to}`).join('; ');

/** "2 Timothy 3:15–17" in the language of the text. */
export function readingTitle(r: Reading, lang: BibleLang): string {
  const name = BOOKS.find((b) => b[0] === r.book)![NAME_AT[lang]];
  return r.to === END && r.from === 1 ? `${name} ${r.chapter}` : `${name} ${r.chapter}:${r.from}${r.to === END ? '–' : r.to > r.from ? `–${r.to}` : ''}`;
}
