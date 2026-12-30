import { createHmac, timingSafeEqual } from 'node:crypto';

/** How long a Mini App session opened from Telegram stays valid. */
const MAX_AGE_S = 24 * 3600;

/**
 * Checks the signed data Telegram gives a Mini App (Telegram.WebApp.initData) and returns the Telegram user's id,
 * or null. Only Telegram and this bot know the token it is signed with, so nobody can pose as someone else.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function telegramUserId(initData: string, botToken: string, now = Date.now()): string | null {
  if (!botToken || !initData || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash') ?? '';
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete('hash');
  const text = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const key = createHmac('sha256', 'WebAppData').update(botToken).digest();
  if (!timingSafeEqual(createHmac('sha256', key).update(text).digest(), Buffer.from(hash, 'hex'))) return null;
  const age = now / 1000 - Number(params.get('auth_date'));
  if (!(age > -300 && age < MAX_AGE_S)) return null;
  try {
    const id = JSON.parse(params.get('user') ?? '')?.id;
    return Number.isSafeInteger(id) ? String(id) : null;
  } catch {
    return null;
  }
}
