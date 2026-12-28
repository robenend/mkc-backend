import { sumDonations } from '../common/encrypted-query';
import { PrismaService } from '../prisma.service';

/** Sum of completed donations per campaign. */
export async function campaignTotals(prisma: PrismaService, campaignIds: string[]) {
  if (!campaignIds.length) return new Map<string, { raised: number; donors: number }>();
  const rows = await sumDonations(prisma, ['campaignId'], { campaignId: { in: campaignIds }, status: 'COMPLETED' });
  return new Map(rows.map((r) => [r.campaignId!, { raised: r.amount, donors: r.count }]));
}

export async function withTotals<T extends { id: string; showProgress: boolean }>(prisma: PrismaService, campaigns: T[]) {
  const totals = await campaignTotals(prisma, campaigns.map((c) => c.id));
  return campaigns.map((c) => {
    const t = totals.get(c.id) ?? { raised: 0, donors: 0 };
    return { ...c, raised: c.showProgress ? t.raised : null, donors: c.showProgress ? t.donors : null };
  });
}
