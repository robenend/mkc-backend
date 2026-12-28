import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, NotFoundException, Param, Patch, Post, Query, RawBodyRequest, Req, UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { assertBranchAccess, assertCan, AuthUser, branchScopeWhere } from '../auth/permissions';
import { optDate, optEmail, optId, optText, pageParams, sortParam, str } from '../common/validation';
import { amountText, groupAmounts, inIdOrder, matchesText, sortByField, sumDonations } from '../common/encrypted-query';
import { PrismaService } from '../prisma.service';
import { GivingService } from './giving.service';

const checkoutSchema = z.object({
  campaignSlug: optText(100),
  branchId: optId(),
  amount: z.coerce.number().min(1).max(10_000_000),
  currency: z.string().length(3).toUpperCase().optional(),
  donorName: optText(120),
  donorEmail: optEmail(),
  donorPhone: optText(50),
  anonymous: z.boolean().default(false),
});

@Controller('public/giving')
export class PublicGivingController {
  constructor(
    private readonly giving: GivingService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('options')
  options() {
    return { provider: this.giving.provider.name, online: this.giving.provider.online };
  }

  @Post('checkout')
  @HttpCode(201)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async checkout(@Body() body: unknown) {
    const input = checkoutSchema.parse(body);
    if (this.giving.provider.online && !input.donorEmail && !input.donorPhone) {
      throw new BadRequestException('Please give an email address or phone number for your receipt');
    }
    return this.giving.checkout(input);
  }

  /** Receipt / confirmation page data. Only non-sensitive fields are returned. */
  @Get('receipt/:key')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async receipt(@Param('key') key: string) {
    const donation = await this.giving.forReceipt(key);
    if (!donation) throw new NotFoundException('Gift not found');
    const campaign = donation.campaignId
      ? await this.prisma.campaign.findUnique({ where: { id: donation.campaignId }, select: { title: true, slug: true, bankInstructions: true } })
      : null;
    return {
      txRef: donation.txRef,
      status: donation.status,
      amount: donation.amount,
      currency: donation.currency,
      method: donation.method,
      receiptNumber: donation.receiptNumber,
      donorName: donation.anonymous ? null : donation.donorName,
      date: donation.completedAt ?? donation.createdAt,
      campaign: campaign ? { title: campaign.title, slug: campaign.slug } : null,
      instructions: donation.status === 'PENDING' && donation.method !== 'ONLINE' ? campaign?.bankInstructions ?? null : null,
    };
  }

  @Post('webhook/:provider')
  @HttpCode(200)
  async webhook(@Param('provider') provider: string, @Req() req: RawBodyRequest<Request>) {
    if (provider !== this.giving.provider.name || !req.rawBody) throw new NotFoundException();
    if (!this.giving.provider.verifyWebhook(req.rawBody, req.headers)) throw new ForbiddenException('Invalid signature');
    const txRef = this.giving.provider.webhookTxRef(req.body);
    if (txRef) await this.giving.reconcile(txRef);
    return { received: true };
  }
}

const recordSchema = z.object({
  campaignId: optId(),
  branchId: optId(),
  amount: z.coerce.number().positive().max(1e12),
  currency: z.string().length(3).toUpperCase().default('ETB'),
  method: z.enum(['BANK_TRANSFER', 'CASH', 'OTHER']),
  donorName: optText(120),
  donorEmail: optEmail(),
  donorPhone: optText(50),
  anonymous: z.boolean().default(false),
  note: optText(1000),
  receivedAt: optDate(),
});

function csvCell(v: unknown) {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // prevent spreadsheet formula injection
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

@Controller('manage/donations')
@UseGuards(AuthGuard)
export class ManageDonationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly giving: GivingService,
  ) {}

  private where(user: AuthUser, query: Record<string, unknown>) {
    const and: object[] = [branchScopeWhere(user)];
    if (str(query.campaignId)) and.push({ campaignId: str(query.campaignId) });
    if (str(query.status)) and.push({ status: str(query.status) });
    const from = str(query.from);
    const to = str(query.to);
    if (from) and.push({ createdAt: { gte: new Date(from) } });
    if (to) and.push({ createdAt: { lte: new Date(to) } });
    return { AND: and };
  }

  /** Every gift matching the filters and search, in order, with just enough to page and total them. */
  private async matching(user: AuthUser, query: Record<string, unknown>, fallback: object) {
    const sort = str(query.sort);
    const encryptedSort = sort === 'amount' || sort === 'donorName' ? sort : null;
    const rows = await this.prisma.donation.findMany({
      where: this.where(user, query),
      orderBy: encryptedSort ? { id: 'asc' } : sortParam(query, ['createdAt', 'status', 'method', 'campaign.title'], fallback),
      select: { id: true, amount: true, currency: true, status: true, donorName: true, donorEmail: true, txRef: true, receiptNumber: true },
    });
    const q = str(query.q);
    const found = q ? rows.filter((r) => matchesText(r, ['donorName', 'donorEmail', 'txRef', 'receiptNumber'], q)) : rows;
    return encryptedSort ? sortByField(found, encryptedSort, query.dir === 'desc' ? 'desc' : 'asc', encryptedSort === 'amount') : found;
  }

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'donations', 'read');
    const { page, pageSize, skip, take } = pageParams(query, 25);
    const found = await this.matching(user, query, { createdAt: 'desc' });
    const items = await inIdOrder(found.slice(skip, skip + take).map((r) => r.id), (where) =>
      this.prisma.donation.findMany({ where, include: { campaign: { select: { title: true } }, branch: { select: { name: true } } } }),
    );
    const totals = groupAmounts(found.filter((r) => r.status === 'COMPLETED'), ['currency']);
    return { items, total: found.length, page, pageSize, totals };
  }

  @Get('export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="donations.csv"')
  async export(@CurrentUser() user: AuthUser, @Query() query: Record<string, unknown>) {
    assertCan(user, 'donations', 'read');
    const all = await this.prisma.donation.findMany({
      where: this.where(user, query),
      orderBy: { createdAt: 'asc' },
      include: { campaign: { select: { title: true } }, branch: { select: { name: true } } },
    });
    const q = str(query.q);
    const rows = (q ? all.filter((r) => matchesText(r, ['donorName', 'donorEmail', 'txRef', 'receiptNumber'], q)) : all).slice(0, 50_000);
    await this.audit.log(user, 'export', 'Donation', null, { summary: `Exported ${rows.length} donations` });
    const header = ['Date', 'Completed', 'Receipt', 'Reference', 'Status', 'Method', 'Amount', 'Currency', 'Campaign', 'Branch', 'Donor', 'Email', 'Phone', 'Note'];
    const lines = rows.map((d) =>
      [
        d.createdAt, d.completedAt, d.receiptNumber, d.txRef, d.status, d.method, d.amount, d.currency,
        d.campaign?.title, d.branch?.name, d.anonymous ? 'Anonymous' : d.donorName, d.donorEmail, d.donorPhone, d.note,
      ].map(csvCell).join(','),
    );
    return '﻿' + [header.join(','), ...lines].join('\r\n');
  }

  /** Record a gift received offline (bank transfer, cash). */
  @Post()
  async record(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    assertCan(user, 'donations', 'create');
    const input = recordSchema.parse(body);
    let branchId = input.branchId ?? null;
    if (input.campaignId) {
      const campaign = await this.prisma.campaign.findUnique({ where: { id: input.campaignId } });
      if (!campaign) throw new BadRequestException('Unknown campaign');
      branchId = campaign.branchId;
    }
    assertBranchAccess(user, branchId);
    const when = input.receivedAt ?? new Date();
    const donation = await this.prisma.donation.create({
      data: {
        campaignId: input.campaignId,
        branchId,
        amount: amountText(input.amount),
        currency: input.currency,
        method: input.method,
        donorName: input.donorName,
        donorEmail: input.donorEmail,
        donorPhone: input.donorPhone,
        anonymous: input.anonymous,
        note: input.note,
        provider: 'manual',
        txRef: await this.giving.newGiftReference(),
        status: 'COMPLETED',
        completedAt: when,
        receiptNumber: await this.giving.newReceiptNumber(),
        recordedById: user.id,
      },
    });
    await this.audit.log(user, 'create', 'Donation', donation.id, { branchId, summary: `Recorded ${input.amount} ${input.currency}` });
    return donation;
  }

  @Patch(':id')
  async update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    assertCan(user, 'donations', 'update');
    const input = z.object({ status: z.enum(['PENDING', 'COMPLETED', 'FAILED', 'REFUNDED']).optional(), note: optText(1000) }).parse(body);
    const donation = await this.prisma.donation.findFirst({ where: { AND: [{ id }, branchScopeWhere(user)] } });
    if (!donation) throw new NotFoundException();
    const completing = input.status === 'COMPLETED' && donation.status !== 'COMPLETED';
    const updated = await this.prisma.donation.update({
      where: { id },
      data: {
        status: input.status,
        note: input.note,
        ...(completing ? { completedAt: new Date(), receiptNumber: donation.receiptNumber ?? (await this.giving.newReceiptNumber()) } : {}),
      },
    });
    await this.audit.log(user, 'update', 'Donation', id, {
      branchId: donation.branchId,
      changes: input.status ? { status: { from: donation.status, to: input.status } } : undefined,
    });
    return updated;
  }

  /** Re-check a pending online payment with the provider. */
  @Post(':id/verify')
  @HttpCode(200)
  async verify(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    assertCan(user, 'donations', 'update');
    const donation = await this.prisma.donation.findFirst({ where: { AND: [{ id }, branchScopeWhere(user)] } });
    if (!donation) throw new NotFoundException();
    return this.giving.reconcile(donation.txRef);
  }

  /** Per-campaign report. */
  @Get('report')
  async report(@CurrentUser() user: AuthUser) {
    assertCan(user, 'donations', 'read');
    const campaigns = await this.prisma.campaign.findMany({
      where: branchScopeWhere(user),
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, goalAmount: true, currency: true, status: true, endsAt: true, branch: { select: { name: true } } },
    });
    const sums = await sumDonations(this.prisma, ['campaignId', 'status'], { campaignId: { in: campaigns.map((c) => c.id) } });
    return campaigns.map((c) => {
      const mine = sums.filter((s) => s.campaignId === c.id);
      const completed = mine.find((s) => s.status === 'COMPLETED');
      const pending = mine.find((s) => s.status === 'PENDING');
      return {
        ...c,
        raised: completed?.amount ?? 0,
        gifts: completed?.count ?? 0,
        pending: pending?.amount ?? 0,
      };
    });
  }
}
