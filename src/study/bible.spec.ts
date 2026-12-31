import { parseReadings, pick, readingTitle } from './bible';
import { verseText } from './bible.service';

const read = (s: string) => parseReadings(s)?.map((r) => `${r.book} ${r.chapter}:${r.from}-${r.to}`).join(' ') ?? null;

describe('Bible readings', () => {
  it('means the same in the three languages', () => {
    for (const [want, ...ways] of [
      ['2TI 3:15-17', '2 Timothy 3:15-17', '2 ጢሞቴዎስ 3:15-17', '2ኛ ወደ ጢሞቴዎስ 3፥15–17', '2 Xiimotewos 3:15-17', '2 Tim. 3:15-17'],
      ['JHN 14:16-17 JHN 14:26-26', 'John 14:16-17, 26', 'ዮሐንስ 14:16-17፣ 26', 'የዮሐንስ ወንጌል 14:16-17፣26', 'Yohannis 14:16-17, 26'],
      ['GEN 1:26-27 ROM 5:12-12', 'Genesis 1:26-27; Romans 5:12', 'ዘፍጥረት 1:26-27፤ ሮሜ 5:12', 'ኦሪት ዘፍጥረት 1:26-27፤ ወደ ሮሜ ሰዎች 5:12', 'Uumama 1:26-27; Roomaa 5:12'],
      ['REV 21:1-7', 'Revelation 21:1-7', 'ራእይ 21:1-7', 'የዮሐንስ ራዕይ 21:1-7', 'Mul’ata 21:1-7', "Mul'ata 21:1-7"],
      ['1CO 11:23-29 JHN 13:1-17', '1 Corinthians 11:23-29; John 13:1-17', '1 ቆሮንቶስ 11:23-29፤ ዮሐንስ 13:1-17', '1 Qorontos 11:23-29; Yohaannis 13:1-17'],
      ['1JN 4:8-8', '1 John 4:8', '1ኛ ዮሐንስ 4:8', '1 Yohannis 4:8'],
      ['PSA 23:1-999', 'Psalm 23', 'መዝሙር 23', 'መዝሙረ ዳዊት 23', 'Faarfannaa 23'],
      ['HEB 1:14-14', 'Heb 1:14', 'ዕብራውያን 1:14', 'እብራውያን 1:14', 'Ibroota 1:14'],
    ]) for (const way of ways) expect([way, read(way)]).toEqual([way, want]);
  });
  it('understands chapters, verses in two chapters and books with one chapter', () => {
    expect(read('Mark 1-2')).toBe('MRK 1:1-999 MRK 2:1-999');
    expect(read('Mark 1:40–2:5')).toBe('MRK 1:40-999 MRK 2:1-5');
    expect(read('Genesis 1:26; 2:7')).toBe('GEN 1:26-26 GEN 2:7-7');
    expect(read('Jude 3')).toBe('JUD 1:3-3');
  });
  it('gives up on what is not a reading', () => {
    for (const s of ['', null, 'Read the whole letter', 'Matthew', 'Mark 17:1', 'Mark 1:9-3', 'Hezekiah 3:1', 'Ju 1', 'Genesis 1-50', 'John 3:16 and more', 'ማርቆስ 0:4']) expect([s, parseReadings(s)]).toEqual([s, null]);
  });
  it('shows joined verses whole, with both numbers', () => {
    const v = [{ n: 18, text: 'ሀ' }, { n: 19, text: '-' }, { n: 20, text: 'ለ' }, { n: 21, text: '፤' }, { n: 22, text: 'መ' }];
    expect(pick(v, 19, 20)).toEqual([{ n: '19–20', text: 'ለ' }]);
    expect(pick(v, 19, 19)).toEqual([{ n: '19–20', text: 'ለ' }]);
    expect(pick(v, 18, 18)).toEqual([{ n: '18', text: 'ሀ' }]);
    expect(pick(v, 20, 999).map((x) => x.n)).toEqual(['19–20', '21–22']);
  });
  it('names the reading and cleans the text', () => {
    expect(readingTitle(parseReadings('2 Timothy 3:15-17')![0], 'am')).toBe('2 ጢሞቴዎስ 3:15–17');
    expect(readingTitle(parseReadings('መዝሙር 23')![0], 'en')).toBe('Psalms 23');
    expect(verseText(['Every Scripture is God-breathed and', { noteId: 3 } as object, { text: 'profitable' }])).toBe('Every Scripture is God-breathed and profitable');
    expect(verseText(['፤ እግዚአብሔርም አለ።'])).toBe('እግዚአብሔርም አለ።');
  });
});
