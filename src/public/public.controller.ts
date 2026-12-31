import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { sortByField, sortByKeys, speakerIdsNamed } from '../common/encrypted-query';
import { publicContentWhere } from '../common/publishing';
import { pageParams, str } from '../common/validation';
import { withTotals } from '../giving/campaign-totals';
import { PrismaService } from '../prisma.service';
import { SettingsService } from '../settings/settings.service';
import { TranslationService } from '../translations/translations.service';

const branchSummary = { select: { id: true, name: true, slug: true } };
const sermonInclude = {
  speaker: { select: { id: true, name: true, slug: true, title: true, guest: true, affiliation: true } },
  category: { select: { id: true, name: true, slug: true } },
  branch: branchSummary,
};
const sermonListSelect = {
  id: true, slug: true, title: true, preachedOn: true, scripture: true, description: true,
  audioUrl: true, videoUrl: true, imageUrl: true, imageAlt: true, showViews: true, ...sermonInclude,
};
const eventInclude = { branch: branchSummary, ministry: { select: { id: true, name: true, slug: true } } };
const newsListSelect = {
  id: true, slug: true, title: true, excerpt: true, imageUrl: true, imageAlt: true, publishAt: true, createdAt: true, showViews: true,
  category: { select: { id: true, name: true, slug: true } }, branch: branchSummary,
};
const staffSelect = {
  id: true, slug: true, name: true, position: true, bio: true, photoUrl: true, photoAlt: true,
  email: true, phone: true, showContact: true, branch: branchSummary, ministry: { select: { id: true, name: true, slug: true } },
};

/** Strip contact details from staff who have not opted in to showing them. */
function publicStaff<T extends { showContact: boolean; email: string | null; phone: string | null }>(s: T) {
  return s.showContact ? s : { ...s, email: null, phone: null };
}

type Counted = { id: string; showViews?: boolean; views?: number };
/** Adds `views` to items that show it, in place. For the others nothing is sent, not even that it is hidden. */
export async function addViews(prisma: Pick<PrismaService, 'contentVisit'>, groups: Record<string, unknown>) {
  const rows = ['Sermon', 'NewsPost', 'Event'].flatMap((entity) => [groups[entity]].flat().filter((r): r is Counted => !!r).map((row) => ({ entity, row })));
  const shown = rows.filter(({ row }) => row.showViews);
  if (shown.length) {
    const sums = await prisma.contentVisit.groupBy({
      by: ['entity', 'entityId'], _sum: { views: true },
      where: { OR: [...new Set(shown.map((r) => r.entity))].map((entity) => ({ entity, entityId: { in: shown.filter((r) => r.entity === entity).map((r) => r.row.id) } })) },
    });
    const views = new Map(sums.map((x) => [`${x.entity}:${x.entityId}`, x._sum.views ?? 0]));
    for (const { entity, row } of shown) row.views = views.get(`${entity}:${row.id}`) ?? 0;
  }
  for (const { row } of rows) delete row.showViews;
}

/** Active campaigns: published, started, and not yet ended. */
function activeCampaignWhere(now = new Date()) {
  return {
    AND: [
      publicContentWhere(now),
      { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
      { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
    ],
  };
}

const notCancelledUpcoming = (now: Date) => ({
  cancelled: false,
  OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }],
});

/**
 * Read-only API for the public website. Only published content from enabled branches is returned.
 * `?lang=am` shows texts in that language where a checked translation exists.
 */
@Controller('public')
export class PublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly translations: TranslationService,
  ) {}

  /** Before sending: texts in the visitor's language, and view counts for the items whose editors chose to show them. */
  private async finish(lang: unknown, groups: Record<string, unknown>) {
    await Promise.all([this.translations.localize(lang, groups), addViews(this.prisma, groups)]);
  }

  @Get('site')
  async site(@Query('lang') lang?: string) {
    const [settings, branches] = await Promise.all([
      this.settings.publicSettings().then((s) => this.translations.localizeSettings(lang, s)),
      this.prisma.branch.count({ where: { enabled: true } }),
    ]);
    return { settings, branchCount: branches };
  }

  @Get('home')
  async home(@Query('lang') lang?: string) {
    const now = new Date();
    const published = publicContentWhere(now);
    const [ministries, sermons, news, events, campaigns, counts] = await Promise.all([
      this.prisma.ministry.findMany({
        where: publicContentWhere(now, { branchRelation: false }),
        orderBy: [{ featured: 'desc' }, { sortOrder: 'asc' }],
        take: 6,
        select: { id: true, slug: true, name: true, summary: true, imageUrl: true, imageAlt: true },
      }),
      this.prisma.sermon.findMany({ where: published, orderBy: { preachedOn: 'desc' }, take: 3, select: sermonListSelect }),
      this.prisma.newsPost.findMany({
        where: published,
        orderBy: [{ featured: 'desc' }, { publishAt: { sort: 'desc', nulls: 'last' } }],
        take: 3,
        select: newsListSelect,
      }),
      this.prisma.event.findMany({
        where: { AND: [published, notCancelledUpcoming(now)] },
        orderBy: { startsAt: 'asc' },
        take: 3,
        include: eventInclude,
      }),
      // Only current, featured campaigns appear on the home page.
      this.prisma.campaign.findMany({
        where: { AND: [activeCampaignWhere(now), { featured: true }] },
        orderBy: { endsAt: { sort: 'asc', nulls: 'last' } },
        take: 3,
      }),
      Promise.all([
        this.prisma.ministry.count({ where: publicContentWhere(now, { branchRelation: false }) }),
        this.prisma.sermon.count({ where: published }),
        this.prisma.event.count({ where: { AND: [published, notCancelledUpcoming(now)] } }),
        this.prisma.staffMember.count({ where: { published: true } }),
      ]).then(([ministries, sermons, events, staff]) => ({ ministries, sermons, events, staff })),
    ]);
    await this.finish(lang, { Ministry: ministries, Sermon: sermons, NewsPost: news, Event: events, Campaign: campaigns });
    return { ministries, sermons, news, events, campaigns: await withTotals(this.prisma, campaigns), counts };
  }

  // ─── Branches ────────────────────────────────────────────────────────────

  @Get('branches')
  async branches(@Query('lang') lang?: string) {
    const branches = await this.prisma.branch.findMany({
      where: { enabled: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true, slug: true, name: true, description: true, city: true, region: true,
        address: true, logoUrl: true, bannerUrl: true, serviceSchedule: true, phone: true,
      },
    });
    await this.translations.localize(lang, { Branch: branches });
    return branches;
  }

  @Get('branches/:slug')
  async branch(@Param('slug') slug: string, @Query('lang') lang?: string) {
    const branch = await this.prisma.branch.findFirst({ where: { slug, enabled: true } });
    if (!branch) throw new NotFoundException('Branch not found');
    const now = new Date();
    const published = publicContentWhere(now);
    const mine = { branchId: branch.id };
    const [staff, ministries, events, sermons, news, campaigns] = await Promise.all([
      this.prisma.staffMember.findMany({ where: { ...mine, published: true }, orderBy: { sortOrder: 'asc' }, select: staffSelect }),
      this.prisma.ministry.findMany({
        where: { AND: [publicContentWhere(now, { branchRelation: false }), { branches: { some: { id: branch.id } } }] },
        select: { id: true, slug: true, name: true, summary: true },
      }),
      this.prisma.event.findMany({
        where: { AND: [published, mine, notCancelledUpcoming(now)] },
        orderBy: { startsAt: 'asc' },
        take: 6,
        include: eventInclude,
      }),
      this.prisma.sermon.findMany({ where: { AND: [published, mine] }, orderBy: { preachedOn: 'desc' }, take: 6, select: sermonListSelect }),
      this.prisma.newsPost.findMany({
        where: { AND: [published, mine] },
        orderBy: { publishAt: { sort: 'desc', nulls: 'last' } },
        take: 6,
        select: newsListSelect,
      }),
      this.prisma.campaign.findMany({ where: { AND: [activeCampaignWhere(now), mine] }, take: 3 }),
    ]);
    await this.finish(lang, { Branch: branch, StaffMember: staff, Ministry: ministries, Event: events, Sermon: sermons, NewsPost: news, Campaign: campaigns });
    return {
      branch,
      staff: staff.map(publicStaff),
      ministries,
      events,
      sermons,
      news,
      campaigns: await withTotals(this.prisma, campaigns),
    };
  }

  // ─── Leadership ──────────────────────────────────────────────────────────

  @Get('staff')
  async staff(@Query() query: Record<string, unknown>) {
    const branchSlug = str(query.branch);
    const { page, pageSize, skip, take } = pageParams(query, 12, 100);
    const where = branchSlug
      ? { published: true, branch: { slug: branchSlug, enabled: true } }
      : { published: true, OR: [{ branchId: null }, { branch: { enabled: true } }] };
    // Names are encrypted, so staff are put in order here.
    const all = await this.prisma.staffMember.findMany({ where, select: { ...staffSelect, sortOrder: true } });
    const items = sortByKeys(all, [['sortOrder', 'asc'], ['name', 'asc'], ['id', 'asc']]).slice(skip, skip + take);
    await this.translations.localize(query.lang, { StaffMember: items });
    return { items: items.map(({ sortOrder: _order, ...s }) => publicStaff(s)), total: all.length, page, pageSize };
  }

  // ─── Ministries ──────────────────────────────────────────────────────────

  @Get('ministries')
  async ministries(@Query() query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageParams(query, 9, 60);
    const where = publicContentWhere(new Date(), { branchRelation: false });
    const [items, total] = await Promise.all([
      this.prisma.ministry.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip,
        take,
        select: { id: true, slug: true, name: true, summary: true, imageUrl: true, imageAlt: true },
      }),
      this.prisma.ministry.count({ where }),
    ]);
    await this.translations.localize(query.lang, { Ministry: items });
    return { items, total, page, pageSize };
  }

  @Get('ministries/:slug')
  async ministry(@Param('slug') slug: string, @Query('lang') lang?: string) {
    const now = new Date();
    const ministry = await this.prisma.ministry.findFirst({
      where: { AND: [{ slug }, publicContentWhere(now, { branchRelation: false })] },
      include: { branches: { where: { enabled: true }, select: { id: true, name: true, slug: true } } },
    });
    if (!ministry) throw new NotFoundException('Ministry not found');
    const published = publicContentWhere(now);
    const mine = { ministryId: ministry.id };
    const [leaders, events, news, sermons, all] = await Promise.all([
      this.prisma.staffMember.findMany({ where: { ...mine, published: true }, orderBy: { sortOrder: 'asc' }, select: staffSelect }),
      this.prisma.event.findMany({ where: { AND: [published, mine, notCancelledUpcoming(now)] }, orderBy: { startsAt: 'asc' }, take: 6, include: eventInclude }),
      this.prisma.newsPost.findMany({ where: { AND: [published, mine] }, orderBy: { publishAt: { sort: 'desc', nulls: 'last' } }, take: 6, select: newsListSelect }),
      this.prisma.sermon.findMany({ where: { AND: [published, mine] }, orderBy: { preachedOn: 'desc' }, take: 6, select: sermonListSelect }),
      // Every ministry in display order: the sidebar list and previous/next links.
      this.prisma.ministry.findMany({
        where: publicContentWhere(now, { branchRelation: false }),
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        take: 60,
        select: { id: true, slug: true, name: true, summary: true, imageUrl: true, imageAlt: true },
      }),
    ]);
    const at = all.findIndex((x) => x.id === ministry.id);
    const prev = at > 0 ? all[at - 1] : null;
    const next = at >= 0 && at < all.length - 1 ? all[at + 1] : null;
    await this.finish(lang, { Ministry: [ministry, ...all], StaffMember: leaders, Event: events, NewsPost: news, Sermon: sermons });
    return { ministry, leaders: leaders.map(publicStaff), events, news, sermons, others: all, prev, next };
  }

  // ─── Sermons ─────────────────────────────────────────────────────────────

  @Get('sermons')
  async sermons(@Query() query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageParams(query, 12, 48);
    const and: object[] = [publicContentWhere()];
    const q = str(query.q);
    if (q) {
      and.push({
        OR: [
          { title: { contains: q, mode: 'insensitive' } },
          { scripture: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
          { speakerId: { in: await speakerIdsNamed(this.prisma, q) } },
          { id: { in: await this.translations.idsMatching(query.lang, 'Sermon', q, ['title', 'scripture', 'description']) } },
        ],
      });
    }
    if (str(query.speaker)) and.push({ speaker: { slug: str(query.speaker) } });
    if (str(query.category)) and.push({ category: { slug: str(query.category) } });
    if (str(query.branch)) and.push({ branch: { slug: str(query.branch) } });
    const where = { AND: and };
    const [items, total] = await Promise.all([
      this.prisma.sermon.findMany({ where, orderBy: { preachedOn: 'desc' }, skip, take, select: sermonListSelect }),
      this.prisma.sermon.count({ where }),
    ]);
    await this.finish(query.lang, { Sermon: items });
    return { items, total, page, pageSize };
  }

  @Get('sermon-filters')
  async sermonFilters(@Query('lang') lang?: string) {
    const used = { sermons: { some: publicContentWhere() } };
    const [speakers, categories] = await Promise.all([
      this.prisma.speaker.findMany({ where: used, select: { id: true, name: true, slug: true } }).then((s) => sortByField(s, 'name', 'asc')),
      this.prisma.sermonCategory.findMany({ where: used, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } }),
    ]);
    await this.translations.localize(lang, { Speaker: speakers, SermonCategory: categories });
    return { speakers, categories };
  }

  @Get('sermons/:slug')
  async sermon(@Param('slug') slug: string, @Query('lang') lang?: string) {
    const sermon = await this.prisma.sermon.findFirst({
      where: { AND: [{ slug }, publicContentWhere()] },
      include: {
        ...sermonInclude,
        speaker: { select: { id: true, name: true, slug: true, title: true, guest: true, affiliation: true, bio: true, photoUrl: true } },
        ministry: { select: { id: true, name: true, slug: true } },
      },
    });
    if (!sermon) throw new NotFoundException('Sermon not found');
    const published = publicContentWhere();
    const order = [{ preachedOn: 'desc' as const }, { createdAt: 'desc' as const }];
    const sameSeriesOrSpeaker = [
      ...(sermon.categoryId ? [{ categoryId: sermon.categoryId }] : []),
      ...(sermon.speakerId ? [{ speakerId: sermon.speakerId }] : []),
    ];
    const [newer, older, related, latest] = await Promise.all([
      this.prisma.sermon.findFirst({
        where: { AND: [published, { OR: [{ preachedOn: { gt: sermon.preachedOn } }, { preachedOn: sermon.preachedOn, createdAt: { gt: sermon.createdAt } }] }] },
        orderBy: [{ preachedOn: 'asc' }, { createdAt: 'asc' }],
        select: sermonListSelect,
      }),
      this.prisma.sermon.findFirst({
        where: { AND: [published, { OR: [{ preachedOn: { lt: sermon.preachedOn } }, { preachedOn: sermon.preachedOn, createdAt: { lt: sermon.createdAt } }] }] },
        orderBy: order,
        select: sermonListSelect,
      }),
      sameSeriesOrSpeaker.length
        ? this.prisma.sermon.findMany({ where: { AND: [published, { id: { not: sermon.id } }, { OR: sameSeriesOrSpeaker }] }, orderBy: order, take: 3, select: sermonListSelect })
        : Promise.resolve([]),
      this.prisma.sermon.findMany({ where: { AND: [published, { id: { not: sermon.id } }] }, orderBy: order, take: 6, select: sermonListSelect }),
    ]);
    // "More messages": same series or preacher first, topped up with the latest.
    const more = [...related, ...latest.filter((x) => !related.some((r) => r.id === x.id))].slice(0, 3);
    await this.finish(lang, { Sermon: [sermon, newer, older, ...more] });
    return { ...sermon, newer, older, more };
  }

  // ─── Events ──────────────────────────────────────────────────────────────

  @Get('events')
  async events(@Query() query: Record<string, unknown>) {
    const now = new Date();
    const { page, pageSize, skip, take } = pageParams(query, 12, 48);
    const past = query.when === 'past';
    const and: object[] = [publicContentWhere(now)];
    and.push(past ? { startsAt: { lt: now }, OR: [{ endsAt: null }, { endsAt: { lt: now } }] } : { OR: [{ startsAt: { gte: now } }, { endsAt: { gte: now } }] });
    if (str(query.branch)) and.push({ branch: { slug: str(query.branch) } });
    if (str(query.ministry)) and.push({ ministry: { slug: str(query.ministry) } });
    const where = { AND: and };
    const [items, total] = await Promise.all([
      this.prisma.event.findMany({ where, orderBy: { startsAt: past ? 'desc' : 'asc' }, skip, take, include: eventInclude }),
      this.prisma.event.count({ where }),
    ]);
    await this.finish(query.lang, { Event: items });
    return { items, total, page, pageSize };
  }

  @Get('events/:slug')
  async event(@Param('slug') slug: string, @Query('lang') lang?: string) {
    const event = await this.prisma.event.findFirst({ where: { AND: [{ slug }, publicContentWhere()] }, include: eventInclude });
    if (!event) throw new NotFoundException('Event not found');
    const now = new Date();
    // A few other upcoming events, the same ministry's first.
    const upcoming = await this.prisma.event.findMany({
      where: { AND: [publicContentWhere(now), notCancelledUpcoming(now), { id: { not: event.id } }] },
      orderBy: { startsAt: 'asc' },
      take: 6,
      include: eventInclude,
    });
    const more = [...upcoming.filter((x) => event.ministryId && x.ministryId === event.ministryId), ...upcoming.filter((x) => !event.ministryId || x.ministryId !== event.ministryId)].slice(0, 3);
    await this.finish(lang, { Event: [event, ...more] });
    return { ...event, more };
  }

  // ─── News ────────────────────────────────────────────────────────────────

  @Get('news')
  async news(@Query() query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageParams(query, 9, 48);
    const and: object[] = [publicContentWhere()];
    if (str(query.category)) and.push({ category: { slug: str(query.category) } });
    if (str(query.branch)) and.push({ branch: { slug: str(query.branch) } });
    const where = { AND: and };
    const [items, total, categories] = await Promise.all([
      this.prisma.newsPost.findMany({ where, orderBy: { publishAt: { sort: 'desc', nulls: 'last' } }, skip, take, select: newsListSelect }),
      this.prisma.newsPost.count({ where }),
      this.prisma.category.findMany({ where: { posts: { some: publicContentWhere() } }, orderBy: { name: 'asc' }, select: { id: true, name: true, slug: true } }),
    ]);
    await this.finish(query.lang, { NewsPost: items, Category: categories });
    return { items, total, page, pageSize, categories };
  }

  @Get('news/:slug')
  async newsPost(@Param('slug') slug: string, @Query('lang') lang?: string) {
    const post = await this.prisma.newsPost.findFirst({
      where: { AND: [{ slug }, publicContentWhere()] },
      include: { category: { select: { id: true, name: true, slug: true } }, branch: branchSummary, ministry: { select: { id: true, name: true, slug: true } } },
    });
    if (!post) throw new NotFoundException('Article not found');
    const published = publicContentWhere();
    const [stream, categories] = await Promise.all([
      // Latest articles in list order: the sidebar's "latest stories" and the newer/older links.
      this.prisma.newsPost.findMany({
        where: published,
        orderBy: [{ publishAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        take: 200,
        select: newsListSelect,
      }),
      this.prisma.category.findMany({
        where: { posts: { some: published } },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, slug: true, _count: { select: { posts: { where: published } } } },
      }),
    ]);
    const at = stream.findIndex((x) => x.id === post.id);
    const recent = stream.filter((x) => x.id !== post.id).slice(0, 4);
    const newer = at > 0 ? stream[at - 1] : null;
    const older = at >= 0 && at < stream.length - 1 ? stream[at + 1] : null;
    await this.finish(lang, { NewsPost: [post, ...recent, newer, older], Category: categories });
    return {
      ...post,
      recent,
      categories: categories.map(({ _count, ...c }) => ({ ...c, count: _count.posts })),
      newer,
      older,
    };
  }

  // ─── Giving ──────────────────────────────────────────────────────────────

  @Get('campaigns')
  async campaigns(@Query() query: Record<string, unknown>) {
    const { page, pageSize, skip, take } = pageParams(query, 9, 60);
    const where = activeCampaignWhere();
    const [campaigns, total] = await Promise.all([
      this.prisma.campaign.findMany({
        where,
        orderBy: [{ featured: 'desc' }, { endsAt: { sort: 'asc', nulls: 'last' } }],
        skip,
        take,
        include: { branch: branchSummary },
      }),
      this.prisma.campaign.count({ where }),
    ]);
    await this.translations.localize(query.lang, { Campaign: campaigns });
    return { items: await withTotals(this.prisma, campaigns), total, page, pageSize };
  }

  @Get('campaigns/:slug')
  async campaign(@Param('slug') slug: string, @Query('lang') lang?: string) {
    // Ended campaigns stay viewable by direct link, but cannot receive new gifts (checked at checkout).
    const campaign = await this.prisma.campaign.findFirst({
      where: { AND: [{ slug }, publicContentWhere()] },
      include: { branch: branchSummary },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    await this.translations.localize(lang, { Campaign: campaign });
    const [withTotal] = await withTotals(this.prisma, [campaign]);
    const now = new Date();
    const active = (!campaign.startsAt || campaign.startsAt <= now) && (!campaign.endsAt || campaign.endsAt >= now);
    return { ...withTotal, active };
  }

  // ─── Search ──────────────────────────────────────────────────────────────

  @Get('search')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async search(@Query('q') qRaw?: string, @Query('lang') lang?: string) {
    const q = (qRaw ?? '').trim().slice(0, 100);
    if (q.length < 2) return { query: q, sermons: [], news: [], events: [], ministries: [], branches: [] };
    const has = (field: string) => ({ [field]: { contains: q, mode: 'insensitive' as const } });
    const now = new Date();
    const published = publicContentWhere(now);
    const translated = (entity: string, ...paths: string[]) => this.translations.idsMatching(lang, entity, q, paths).then((ids) => ({ id: { in: ids } }));
    const [speakerIds, inSermon, inNews, inEvent, inMinistry, inBranch] = await Promise.all([
      speakerIdsNamed(this.prisma, q),
      translated('Sermon', 'title', 'scripture', 'description'),
      translated('NewsPost', 'title', 'excerpt', 'body'),
      translated('Event', 'title', 'summary', 'location'),
      translated('Ministry', 'name', 'summary', 'description'),
      translated('Branch', 'name', 'city', 'region', 'description'),
    ]);
    const [sermons, news, events, ministries, branches] = await Promise.all([
      this.prisma.sermon.findMany({
        where: { AND: [published, { OR: [has('title'), has('scripture'), has('description'), { speakerId: { in: speakerIds } }, inSermon] }] },
        orderBy: { preachedOn: 'desc' },
        take: 8,
        select: { id: true, slug: true, title: true, preachedOn: true, scripture: true, speaker: { select: { id: true, name: true } } },
      }),
      this.prisma.newsPost.findMany({
        where: { AND: [published, { OR: [has('title'), has('excerpt'), has('body'), inNews] }] },
        orderBy: { publishAt: { sort: 'desc', nulls: 'last' } },
        take: 8,
        select: { id: true, slug: true, title: true, excerpt: true, publishAt: true },
      }),
      this.prisma.event.findMany({
        where: { AND: [published, { cancelled: false }, { OR: [has('title'), has('summary'), has('location'), inEvent] }] },
        orderBy: { startsAt: 'desc' },
        take: 8,
        select: { id: true, slug: true, title: true, startsAt: true, location: true },
      }),
      this.prisma.ministry.findMany({
        where: { AND: [publicContentWhere(now, { branchRelation: false }), { OR: [has('name'), has('summary'), has('description'), inMinistry] }] },
        take: 8,
        select: { id: true, slug: true, name: true, summary: true },
      }),
      this.prisma.branch.findMany({
        where: { enabled: true, OR: [has('name'), has('city'), has('region'), has('description'), inBranch] },
        take: 8,
        select: { id: true, slug: true, name: true, city: true, region: true },
      }),
    ]);
    await this.finish(lang, { Sermon: sermons, NewsPost: news, Event: events, Ministry: ministries, Branch: branches });
    return { query: q, sermons, news, events, ministries, branches };
  }
}
