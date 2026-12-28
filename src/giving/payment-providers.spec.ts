import { createHmac } from 'node:crypto';
import { ChapaProvider } from './payment-providers';

describe('ChapaProvider webhook verification', () => {
  const provider = new ChapaProvider('sk_test', 'whsec');
  const body = Buffer.from(JSON.stringify({ tx_ref: 'GIFT-1', status: 'success' }));
  const sign = (b: Buffer, secret = 'whsec') => createHmac('sha256', secret).update(b).digest('hex');

  it('accepts a correctly signed body', () => {
    expect(provider.verifyWebhook(body, { 'x-chapa-signature': sign(body) })).toBe(true);
  });

  it('rejects an unsigned or wrongly signed body', () => {
    expect(provider.verifyWebhook(body, {})).toBe(false);
    expect(provider.verifyWebhook(body, { 'x-chapa-signature': sign(body, 'other') })).toBe(false);
    expect(provider.verifyWebhook(Buffer.from('{"tx_ref":"GIFT-2"}'), { 'x-chapa-signature': sign(body) })).toBe(false);
  });

  it('rejects everything when no webhook secret is configured', () => {
    expect(new ChapaProvider('sk_test', '').verifyWebhook(body, { 'x-chapa-signature': sign(body) })).toBe(false);
  });
});
