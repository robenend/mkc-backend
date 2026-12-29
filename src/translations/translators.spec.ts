import { serviceInput, TranslatorService } from './translators';

const reply = (status: number, body: unknown = {}) => ({ ok: status === 200, status, json: async () => body }) as Response;
const sent = (init: any) => JSON.parse(init.body);

function make() {
  const db: { row: any } = { row: null };
  const prisma = { setting: { findUnique: async () => db.row, upsert: async ({ create }: any) => { db.row = JSON.parse(JSON.stringify(create)); } } };
  return { db, translator: new TranslatorService(prisma as any) };
}

describe('machine translation', () => {
  const env = process.env;
  beforeEach(() => { process.env = { ...env, ADDIS_API_KEY: 'env-addis-key', GOOGLE_TRANSLATE_API_KEY: '', TRANSLATE_PROVIDER: '' }; });
  afterEach(() => { process.env = env; jest.restoreAllMocks(); });

  it('keeps paragraphs, verses, hashtags and lines whose time changed', async () => {
    const asked: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (_u, init) => {
      const { text } = sent(init);
      asked.push(text);
      return reply(200, { data: { translation: text.includes('8:30') ? 'ganama 2:30' : `[${text}]` } });
    });
    const verse = '"Don’t let anyone look down on you" — 1 Timothy 4:12';
    const out = await make().translator.translate(`Hello\n\nMeet at 8:30 AM\n${verse}\n#Youth #Faith\nRoom 12`, 'en', 'om');
    expect(out).toEqual({ text: `[Hello]\n\nMeet at 8:30 AM\n${verse}\n#Youth #Faith\n[Room 12]`, kept: true });
    expect(asked).not.toContain(verse);
  });

  it('tries once more, and explains when credit has run out', async () => {
    const { translator } = make();
    const f = jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(reply(200, { data: { translation: 'ሰላም' } }));
    expect((await translator.translate('Peace', 'en', 'am')).text).toBe('ሰላም');
    f.mockResolvedValue(reply(402));
    await expect(translator.translate('Peace', 'en', 'am')).rejects.toThrow('run out of credit');
  });

  it('stores keys encrypted, shows only the end, and prefers them to the environment', async () => {
    const { db, translator } = make();
    expect((await translator.settings()).services[0]).toMatchObject({ id: 'addis', keyHint: null, fromServer: true });
    await translator.save({ provider: 'addis', key: 'saved-addis-1234' });
    expect(JSON.stringify(db.row)).not.toContain('saved-addis');
    expect(JSON.stringify(await translator.settings())).not.toContain('saved-addis');
    expect((await translator.settings()).services[0]).toMatchObject({ keyHint: '1234', fromServer: false });
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { data: { translation: 'x' } }));
    await translator.translate('Peace', 'en', 'am');
    expect((f.mock.calls[0][1] as any).headers['x-api-key']).toBe('saved-addis-1234');
    await translator.removeKey('addis');
    expect((await translator.settings()).services[0]).toMatchObject({ keyHint: null, fromServer: true });
  });

  it('switches services and keeps the other keys', async () => {
    const { translator } = make();
    await translator.save({ provider: 'google', key: 'google-key-9999' });
    expect((await translator.list()).map((s) => s.id)).toEqual(['google', 'addis']);
    await translator.save({ provider: 'addis' });
    expect((await translator.list()).map((s) => s.id)).toEqual(['addis', 'google']);
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { data: { translations: [{ translatedText: 'ሰላም' }] } }));
    await translator.translate('Peace', 'en', 'am', 'google');
    expect(sent(f.mock.calls[0][1])).toEqual({ q: 'Peace', source: 'en', target: 'am', format: 'text' });
  });

  it('uses any OpenAI-style service, and never sends its key to a new address', async () => {
    const { translator } = make();
    const other = { provider: 'other' as const, name: 'Gemini', url: 'https://ai.example.com/v1/', model: 'm-1' };
    await expect(translator.save(other)).rejects.toThrow('Enter the key');
    await translator.save({ ...other, key: 'other-key-0000' });
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(reply(200, { choices: [{ message: { content: 'ሰላም' } }] }));
    expect((await translator.translate('Peace', 'en', 'am')).text).toBe('ሰላም');
    expect(f.mock.calls[0][0]).toBe('https://ai.example.com/v1/chat/completions');
    f.mockClear();
    await expect(translator.save({ ...other, url: 'https://evil.example.com' })).rejects.toThrow('key again');
    await expect(translator.test({ ...other, url: 'https://evil.example.com' })).rejects.toThrow('key again');
    expect(f).not.toHaveBeenCalled();
  });

  it('accepts only public https addresses and plain keys', () => {
    const ok = (v: object) => serviceInput.safeParse({ provider: 'other', ...v }).success;
    expect(ok({ url: 'https://api.openai.com/v1' })).toBe(true);
    for (const url of ['http://api.openai.com', 'https://localhost', 'https://127.0.0.1', 'https://[::1]/', 'https://2130706433', 'https://db.internal', 'https://u:p@x.com', 'file:///etc/passwd']) expect([url, ok({ url })]).toEqual([url, false]);
    expect(ok({ key: 'has a space in it' })).toBe(false);
  });
});
