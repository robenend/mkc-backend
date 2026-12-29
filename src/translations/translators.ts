import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { Lang } from './translations.service';

/**
 * Machine translation services for the Translate button. A service is offered to staff when its key is set
 * in the environment, so several can be compared. To add one, add an entry to SERVICES.
 */
interface Service {
  id: string;
  name: string;
  key: () => string | undefined;
  /** Longest text accepted in one request. */
  maxChars: number;
  request: (text: string, from: Lang, to: Lang, key: string) => { url: string; headers: Record<string, string>; body: object };
  read: (reply: any) => unknown;
}

const SERVICES: Service[] = [
  {
    // https://docs.addisassistant.com/docs/capabilities/translation
    id: 'addis', name: 'Addis AI', key: () => process.env.ADDIS_API_KEY, maxChars: 4500,
    request: (text, from, to, key) => ({
      url: 'https://api.addisassistant.com/api/v1/translate', headers: { 'x-api-key': key }, body: { text, source_language: from, target_language: to },
    }),
    read: (r) => r?.data?.translation,
  },
  {
    // https://cloud.google.com/translate/docs/reference/rest/v2/translate
    id: 'google', name: 'Google Translate', key: () => process.env.GOOGLE_TRANSLATE_API_KEY, maxChars: 4500,
    request: (text, from, to, key) => ({
      url: 'https://translation.googleapis.com/language/translate/v2', headers: { 'x-goog-api-key': key }, body: { q: text, source: from, target: to, format: 'text' },
    }),
    read: (r) => r?.data?.translations?.[0]?.translatedText,
  },
];

const log = new Logger('Translators');
export const MAX_TEXT = 20_000;
/** Texts a service must never write: the wording comes from the church's own Bible. */
export const BY_HAND = ['heroVerse'];

/** Services with a key, the preferred one (TRANSLATE_PROVIDER) first. */
export function translators(): { id: string; name: string }[] {
  const preferred = process.env.TRANSLATE_PROVIDER;
  return SERVICES.filter((s) => s.key()).sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred)).map(({ id, name }) => ({ id, name }));
}

/** A quoted verse with its reference: “…” — 1 Timothy 4:12 */
const VERSE = /["“«].+["”»]\s*[-–—(]*\s*(?:[1-3]\s)?\p{L}[\p{L} .]*\s\d+:\d+/u;
const numbers = (s: string) => (s.match(/\d+/g) ?? []).sort().join(' ');
/** Whether the numbers survived. Services sometimes turn 8:30 AM into 2:30 (Ethiopian clock) or change an amount. */
export const sameNumbers = (a: string, b: string) => numbers(a) === numbers(b);

async function ask(service: Service, text: string, from: Lang, to: Lang): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    let status = 0;
    try {
      const { url, headers, body } = service.request(text, from, to, service.key()!);
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
      status = res.status;
      const out = res.ok ? service.read(await res.json()) : null;
      if (typeof out === 'string' && out.trim()) return out.trim();
    } catch (e) {
      log.warn(`${service.name} did not answer: ${(e as Error).name}`);
    }
    if (status) log.warn(`${service.name} answered ${status}`); // never the key or the text
    if (status === 402) throw new ServiceUnavailableException('The translation service account has run out of credit. Top it up, or choose another service.');
    if (status === 401 || status === 403) throw new ServiceUnavailableException('The translation service did not accept its key. An administrator needs to check it.');
    if (attempt === 2) throw new ServiceUnavailableException('The translation service is not answering. Please try again in a minute.');
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * Translates line by line, so paragraphs stay as they are. `kept` is true when lines were left in the
 * original for staff to translate: Bible verses, and lines whose numbers or times the service changed.
 */
export async function machineTranslate(text: string, from: Lang, to: Lang, id?: string): Promise<{ text: string; kept: boolean }> {
  const service = SERVICES.find((s) => s.id === (id ?? translators()[0]?.id) && s.key());
  if (!service) throw new ServiceUnavailableException('No translation service is set up.');
  const lines = text.split('\n');
  let kept = false;
  let next = 0;
  const worker = async () => {
    while (next < lines.length) {
      const i = next++;
      const line = lines[i];
      if (!/\p{L}/u.test(line) || /^\s*(#\S+\s*)+$/.test(line)) continue; // nothing to translate, or only hashtags
      if (VERSE.test(line) || line.length > service.maxChars) { kept = true; continue; }
      const out = (await ask(service, line, from, to)).replace(/\s*\n\s*/g, ' ');
      if (sameNumbers(line, out)) lines[i] = out;
      else kept = true;
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { text: lines.join('\n'), kept };
}
