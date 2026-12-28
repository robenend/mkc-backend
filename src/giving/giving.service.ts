import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Donation } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { amountText } from '../common/encrypted-query';
import { publicContentWhere } from '../common/publishing';
import { config } from '../config';
import { PrismaService } from '../prisma.service';
import { createPaymentProvider, PaymentProvider } from './payment-providers';

export function newReference(prefix: string) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

@Injectable()
export class GivingService {
  readonly provider: PaymentProvider = createPaymentProvider();
  private readonly log = new Logger('GivingService');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async checkout(input: {
    campaignSlug?: string | null;
    branchId?: string | null;
    amount: number;
    currency?: string;
    donorName?: string | null;
    donorEmail?: string | null;
    donorPhone?: string | null;
    anonymous: boolean;
  }) {
    const now = new Date();
    let campaign = null;
    if (input.campaignSlug) {
      campaign = await this.prisma.campaign.findFirst({ where: { AND: [{ slug: input.campaignSlug }, publicContentWhere(now)] } });
      if (!campaign) throw new NotFoundException('Campaign not found');
      if ((campaign.startsAt && campaign.startsAt > now) || (campaign.endsAt && campaign.endsAt < now)) {
        throw new BadRequestException('This campaign is not accepting gifts right now');
      }
    }
    const branchId = campaign?.branchId ?? input.branchId ?? null;
    if (branchId && !campaign) {
      const branch = await this.prisma.branch.findFirst({ where: { id: branchId, enabled: true } });
      if (!branch) throw new BadRequestException('Unknown branch');
    }
    const currency = campaign?.currency ?? input.currency ?? 'ETB';
    const online = this.provider.online && (campaign?.allowOnline ?? true);
    const txRef = newReference('GIFT');
    const donation = await this.prisma.donation.create({
      data: {
        campaignId: campaign?.id,
        branchId,
        amount: amountText(input.amount),
        currency,
        donorName: input.donorName,
        donorEmail: input.donorEmail,
        donorPhone: input.donorPhone,
        anonymous: input.anonymous,
        method: online ? 'ONLINE' : 'BANK_TRANSFER',
        provider: online ? this.provider.name : 'manual',
        txRef,
      },
    });
    if (!online) {
      return { txRef, checkoutUrl: null, instructions: campaign?.bankInstructions ?? null };
    }
    try {
      const { checkoutUrl } = await this.provider.initialize({
        txRef,
        amount: input.amount,
        currency,
        donorName: input.anonymous ? null : input.donorName,
        donorEmail: input.donorEmail,
        donorPhone: input.donorPhone,
        description: campaign?.title ?? 'General giving',
        returnUrl: `${config.publicSiteUrl}/giving/receipt/${txRef}`,
        callbackUrl: `${config.publicApiUrl}/api/v1/public/giving/webhook/${this.provider.name}`,
      });
      return { txRef, checkoutUrl, instructions: null };
    } catch (e) {
      await this.prisma.donation.update({ where: { id: donation.id }, data: { status: 'FAILED', note: 'Could not start payment' } });
      throw new BadRequestException('We could not start the payment. Please try again or use the bank instructions.');
    }
  }

  /** Confirms a pending online donation with the provider. Safe to call repeatedly. */
  async reconcile(txRef: string): Promise<Donation | null> {
    const donation = await this.prisma.donation.findUnique({ where: { txRef } });
    if (!donation || donation.status !== 'PENDING' || donation.provider !== this.provider.name || !this.provider.online) return donation;
    const result = await this.provider.verify(txRef);
    if (result.status === 'PENDING') return donation;
    if (result.status === 'COMPLETED') {
      const amountOk = result.amount === undefined || Math.abs(result.amount - Number(donation.amount)) < 0.01;
      const currencyOk = !result.currency || result.currency.toUpperCase() === donation.currency;
      if (!amountOk || !currencyOk) {
        this.log.warn(`Payment ${txRef} amount/currency mismatch: ${result.amount} ${result.currency}`);
        return this.prisma.donation.update({ where: { txRef }, data: { note: 'Amount mismatch — needs review' } });
      }
      // Conditional update so concurrent webhook + return-page calls only complete it once.
      const { count } = await this.prisma.donation.updateMany({
        where: { txRef, status: 'PENDING' },
        data: { status: 'COMPLETED', completedAt: new Date(), providerRef: result.providerRef, receiptNumber: newReference('R') },
      });
      if (count) await this.audit.log(null, 'complete', 'Donation', donation.id, { branchId: donation.branchId, summary: `Online gift ${txRef}` });
    } else {
      await this.prisma.donation.updateMany({ where: { txRef, status: 'PENDING' }, data: { status: 'FAILED' } });
    }
    return this.prisma.donation.findUnique({ where: { txRef } });
  }
}
