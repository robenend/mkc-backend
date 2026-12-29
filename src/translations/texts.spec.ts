import { applyTexts, collectRecords, leaves, mergeTexts, outdated } from './texts';

const ministry = () => ({
  id: 'm1', name: 'Youth', summary: 'For the young', meets: 'Saturdays, 3:00 PM', contactEmail: 'a@b.c',
  focusAreas: [{ title: 'Bible study', text: 'Weekly' }, { title: 'Sport', text: '' }],
});

describe('translated texts', () => {
  it('lists only non-empty texts that may be translated', () => {
    expect(leaves('Ministry', ministry()).map((l) => l.path)).toEqual(['name', 'summary', 'focusAreas.0.title', 'focusAreas.1.title', 'focusAreas.0.text', 'meets']);
  });

  it('never offers bank or giving instructions', () => {
    expect(leaves('Campaign', { title: 'Roof', bankInstructions: 'Account 1000' }).map((l) => l.path)).toEqual(['title']);
    expect(leaves('Setting:giving', { instructions: 'Account 1000' })).toEqual([]);
  });

  it('shows the translation, and the original where there is none', () => {
    const m = ministry();
    applyTexts('Ministry', m, mergeTexts('Ministry', m, { name: 'ወጣቶች', 'focusAreas.0.title': 'ጥናት', meets: '  ' }, null, true));
    expect(m).toMatchObject({ name: 'ወጣቶች', summary: 'For the young', meets: 'Saturdays, 3:00 PM', focusAreas: [{ title: 'ጥናት' }, { title: 'Sport' }] });
  });

  it('ignores texts the record does not have', () => {
    expect(mergeTexts('Ministry', ministry(), { contactEmail: 'x', slug: 'y', purpose: 'z', __proto__: 'w' } as any, null, true).fields).toEqual({});
  });

  it('after the original changes: facts and list items go back to the original, prose keeps the translation', () => {
    const stored = mergeTexts('Ministry', ministry(), { name: 'ወጣቶች', meets: 'ቅዳሜ 9 ሰዓት', 'focusAreas.0.title': 'ጥናት' }, null, true);
    const changed = { ...ministry(), name: 'Young people', meets: 'Sundays, 2:00 PM', focusAreas: [{ title: 'Sport', text: '' }] };
    expect(outdated('Ministry', changed, stored)).toEqual(['name', 'focusAreas.0.title', 'meets']);
    applyTexts('Ministry', changed, stored);
    expect(changed).toMatchObject({ name: 'ወጣቶች', meets: 'Sundays, 2:00 PM', focusAreas: [{ title: 'Sport' }] });
  });

  it('a draft save keeps "outdated" on texts nobody touched; checking clears it', () => {
    const before = mergeTexts('Ministry', ministry(), { name: 'ወጣቶች', summary: 'ለወጣቶች' }, null, true);
    const changed = { ...ministry(), name: 'Young people', summary: 'For all the young' };
    const draft = mergeTexts('Ministry', changed, { name: 'ወጣት ሰዎች', summary: 'ለወጣቶች' }, before, false);
    expect(outdated('Ministry', changed, draft)).toEqual(['summary']);
    expect(outdated('Ministry', changed, mergeTexts('Ministry', changed, draft.fields, draft, true))).toEqual([]);
  });

  it('finds related records', () => {
    const sermon = { id: 's', category: { id: 'c', name: 'Faith' }, speaker: { id: 'p', name: 'A' }, branch: null };
    expect([...collectRecords('Sermon', [sermon, null, sermon]).values()]).toEqual(['Sermon', 'Speaker', 'SermonCategory']);
  });
});
