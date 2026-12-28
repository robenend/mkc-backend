import { Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config';

export interface CheckoutRequest {
  txRef: string;
  amount: number;
  currency: string;
  donorName?: string | null;
  donorEmail?: string | null;
  donorPhone?: string | null;
  description: string;
  returnUrl: string;
  callbackUrl: string;
}

export interface VerificationResult {
  status: 'COMPLETED' | 'FAILED' | 'PENDING';
  amount?: number;
  currency?: string;
  providerRef?: string;
}

export interface PaymentProvider {
  readonly name: string;
  /** Whether this provider takes payment online (false = pledge + bank instructions). */
  readonly online: boolean;
  initialize(req: CheckoutRequest): Promise<{ checkoutUrl: string | null }>;
  /** Ask the provider for the authoritative status of a transaction. */
  verify(txRef: string): Promise<VerificationResult>;
  /** Check that a webhook really came from the provider. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean;
  /** Extract our transaction reference from a (verified) webhook body. */
  webhookTxRef(body: any): string | null;
}

/** Records gifts as pledges; staff confirm them when the bank transfer arrives. */
export class ManualProvider implements PaymentProvider {
  readonly name = 'manual';
  readonly online = false;
  async initialize() {
    return { checkoutUrl: null };
  }
  async verify(): Promise<VerificationResult> {
    return { status: 'PENDING' };
  }
  verifyWebhook() {
    return false;
  }
  webhookTxRef() {
    return null;
  }
}

function safeEqualHex(a: string, b: string) {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Chapa (Ethiopia). https://developer.chapa.co
 * Webhooks are only used as a trigger: the payment is always re-verified with Chapa's API
 * before a donation is marked complete.
 */
export class ChapaProvider implements PaymentProvider {
  readonly name = 'chapa';
  readonly online = true;
  private readonly base = 'https://api.chapa.co/v1';
  private readonly log = new Logger('ChapaProvider');

  constructor(
    private readonly secretKey: string,
    private readonly webhookSecret: string,
  ) {
    if (!secretKey) throw new Error('CHAPA_SECRET_KEY is required when PAYMENT_PROVIDER=chapa');
  }

  private headers() {
    return { Authorization: `Bearer ${this.secretKey}`, 'Content-Type': 'application/json' };
  }

  async initialize(req: CheckoutRequest) {
    const [first, ...rest] = (req.donorName ?? '').trim().split(/\s+/);
    const res = await fetch(`${this.base}/transaction/initialize`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        amount: req.amount.toFixed(2),
        currency: req.currency,
        email: req.donorEmail || undefined,
        phone_number: req.donorPhone || undefined,
        first_name: first || undefined,
        last_name: rest.join(' ') || undefined,
        tx_ref: req.txRef,
        callback_url: req.callbackUrl,
        return_url: req.returnUrl,
        customization: { title: 'Donation', description: req.description.replace(/[^\w\s.-]/g, '').slice(0, 50) },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json.status !== 'success' || !json.data?.checkout_url) {
      this.log.error(`Chapa initialize failed: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
      throw new Error('The payment provider could not start the payment');
    }
    return { checkoutUrl: json.data.checkout_url as string };
  }

  async verify(txRef: string): Promise<VerificationResult> {
    const res = await fetch(`${this.base}/transaction/verify/${encodeURIComponent(txRef)}`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(15_000),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok || json.status !== 'success') return { status: 'PENDING' };
    const status = String(json.data?.status ?? '').toLowerCase();
    return {
      status: status === 'success' ? 'COMPLETED' : status === 'failed' ? 'FAILED' : 'PENDING',
      amount: json.data?.amount !== undefined ? Number(json.data.amount) : undefined,
      currency: json.data?.currency,
      providerRef: json.data?.reference ?? undefined,
    };
  }

  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>) {
    if (!this.webhookSecret) return false;
    const given = [headers['chapa-signature'], headers['x-chapa-signature']].flat().filter(Boolean) as string[];
    if (!given.length) return false;
    const bodySig = createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
    const secretSig = createHmac('sha256', this.webhookSecret).update(this.webhookSecret).digest('hex');
    return given.some((g) => safeEqualHex(g, bodySig) || safeEqualHex(g, secretSig));
  }

  webhookTxRef(body: any) {
    return typeof body?.tx_ref === 'string' ? body.tx_ref : null;
  }
}

export function createPaymentProvider(): PaymentProvider {
  switch (config.payments.provider) {
    case 'chapa':
      return new ChapaProvider(config.payments.chapaSecretKey, config.payments.chapaWebhookSecret);
    case 'manual':
      return new ManualProvider();
    default:
      throw new Error(`Unsupported PAYMENT_PROVIDER "${config.payments.provider}"`);
  }
}
