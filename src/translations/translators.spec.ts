import { machineTranslate, translators } from './translators';

const reply = (status: number, body: unknown = {}) => ({ ok: status === 200, status, json: async () => body }) as Response;
const sent = (init: any) => JSON.parse(init.body);

describe('machine translation', () => {
  const env = process.env;
  beforeEach(() => { process.env = { ...env, ADDIS_API_KEY: 'k1', GOOGLE_TRANSLATE_API_KEY: '', TRANSLATE_PROVIDER: '' }; });
  afterEach(() => { process.env = env; jest.restoreAllMocks(); });

  it('offers services with a key, the preferred one first', () => {
    expect(translators().map((s) => s.id)).toEqual(['addis']);
    process.env.GOOGLE_TRANSLATE_API_KEY = 'k2';
    process.env.TRANSLATE_PROVIDER = 'google';
    expect(translators().map((s) => s.id)).toEqual(['google', 'addis']);
  });

  it('keeps paragraphs, verses, hashtags and lines whose time changed', async () => {
    const asked: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (_u, init) => {
      const { text } = sent(init);
      asked.push(text);
      return reply(200, { data: { translation: text.includes('8:30') ? 'ganama 2:30' : `[${text}]` } });
    });
    const verse = '"Don’t let anyone look down on you" — 1 Timothy 4:12';
    const out = await machineTranslate(`Hello\n\nMeet at 8:30 AM\n${verse}\n#Youth #Faith\nRoom 12`, 'en', 'om');
    expect(out).toEqual({ text: `[Hello]\n\nMeet at 8:30 AM\n${verse}\n#Youth #Faith\n[Room 12]`, kept: true });
    expect(asked).not.toContain(verse);
  });

  it('uses the chosen service', async () => {
    process.env.GOOGLE_TRANSLATE_API_KEY = 'k2';
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { data: { translations: [{ translatedText: 'ሰላም' }] } }));
    expect(await machineTranslate('Peace', 'en', 'am', 'google')).toEqual({ text: 'ሰላም', kept: false });
    expect(sent(f.mock.calls[0][1])).toEqual({ q: 'Peace', source: 'en', target: 'am', format: 'text' });
  });

  it('tries once more, and explains when credit has run out', async () => {
    const f = jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(reply(200, { data: { translation: 'ሰላም' } }));
    expect((await machineTranslate('Peace', 'en', 'am')).text).toBe('ሰላም');
    f.mockResolvedValue(reply(402));
    await expect(machineTranslate('Peace', 'en', 'am')).rejects.toThrow('run out of credit');
  });
});
