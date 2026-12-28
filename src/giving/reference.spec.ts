import { GivingService, newReference } from './giving.service';

describe('newReference', () => {
  it('is the word followed by five digits', async () => {
    expect(await newReference('GIFT', async () => false)).toMatch(/^GIFT[1-9]\d{4}$/);
    expect(await newReference('R', async () => false)).toMatch(/^R[1-9]\d{4}$/);
  });

  it('skips taken numbers and grows when five digits are used up', async () => {
    const ref = await newReference('GIFT', async (r) => r.length < 'GIFT'.length + 6);
    expect(ref).toMatch(/^GIFT[1-9]\d{5}$/);
  });
});

describe('public receipt links', () => {
  const gifts = [
    { id: 'cabc123', txRef: 'GIFT48213', status: 'COMPLETED' },
    { id: 'cold456', txRef: 'GIFT-MY7MAR0P-0F4FDDD9', status: 'COMPLETED' },
  ];
  const findUnique = async ({ where }: any) => gifts.find((g) => (where.id ? g.id === where.id : g.txRef === where.txRef)) ?? null;
  const giving = new GivingService({ donation: { findUnique } } as any, {} as any);

  it('open by id or by an old long reference, never by a short one', async () => {
    expect(await giving.forReceipt('cabc123')).toBe(gifts[0]);
    expect(await giving.forReceipt('GIFT-MY7MAR0P-0F4FDDD9')).toBe(gifts[1]);
    expect(await giving.forReceipt('GIFT48213')).toBeNull();
  });
});
