import { sortParam } from './validation';

describe('sortParam', () => {
  const allowed = ['title', 'speaker.name'];
  const fallback = { preachedOn: 'desc' };

  it('sorts by an allowed field, with id as a stable tiebreak', () => {
    expect(sortParam({ sort: 'title', dir: 'desc' }, allowed, fallback)).toEqual([{ title: 'desc' }, { id: 'asc' }]);
  });

  it('defaults to ascending', () => {
    expect(sortParam({ sort: 'title' }, allowed, fallback)).toEqual([{ title: 'asc' }, { id: 'asc' }]);
  });

  it('nests dotted names to sort by a related record', () => {
    expect(sortParam({ sort: 'speaker.name', dir: 'asc' }, allowed, fallback)).toEqual([{ speaker: { name: 'asc' } }, { id: 'asc' }]);
  });

  it('ignores fields that are not allowed (no sorting on private columns)', () => {
    expect(sortParam({ sort: 'passwordHash', dir: 'asc' }, allowed, fallback)).toEqual([fallback]);
  });

  it('falls back when no sort is given', () => {
    expect(sortParam({}, allowed, [fallback])).toEqual([fallback]);
  });
});
