import { addViews } from '../public/public.controller';
import { isRobot, seenSchema } from './reach.controller';

describe('counting visits', () => {
  const ok = { entity: 'Sermon', id: 'cmxpz7bfb000ntk7nb1xnneuk', visitor: '7c0e6a52-5a0b-4c55-9d61-0f1f2b7f8a11', kind: 'view' };
  it('accepts a visit and refuses odd ids, kinds and visitors', () => {
    expect(seenSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ entity: 'Person' }, { id: "x'; drop" }, { visitor: 'short' }, { kind: 'buy' }, { lang: 'xx' }]) expect(seenSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
  });
  it('leaves out robots and link previews', () => {
    expect(isRobot('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36')).toBe(false);
    for (const a of ['Googlebot/2.1', 'TelegramBot (like TwitterBot)', 'facebookexternalhit/1.1', undefined]) expect(isRobot(a)).toBe(true);
  });
});

describe('showing the count to visitors', () => {
  it('adds it only where chosen, and never says it is hidden', async () => {
    const groupBy = jest.fn(async () => [{ entity: 'Sermon', entityId: 'a', _sum: { views: 12 } }]);
    const shared: any = { id: 'a', showViews: true };
    const groups: any = { Sermon: [shared, null, { id: 'b', showViews: false }, shared], NewsPost: { id: 'n', showViews: true }, Campaign: [{ id: 'c' }] };
    await addViews({ contentVisit: { groupBy } } as any, groups);
    expect(groups).toEqual({ Sermon: [{ id: 'a', views: 12 }, null, { id: 'b' }, { id: 'a', views: 12 }], NewsPost: { id: 'n', views: 0 }, Campaign: [{ id: 'c' }] });
    await addViews({ contentVisit: { groupBy } } as any, { Sermon: [{ id: 'b', showViews: false }] });
    expect(groupBy).toHaveBeenCalledTimes(1);
  });
});
