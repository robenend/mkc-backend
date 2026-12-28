import { slugify } from './slug';

describe('slugify', () => {
  it('makes URL-safe slugs', () => {
    expect(slugify('  Addis Ababa Central!  ')).toBe('addis-ababa-central');
    expect(slugify('Église Évangélique')).toBe('eglise-evangelique');
  });
  it('keeps Ethiopic script', () => {
    expect(slugify('መሠረተ ክርስቶስ')).toBe('መሠረተ-ክርስቶስ');
  });
  it('never returns an empty slug', () => {
    expect(slugify('!!!')).toBe('item');
  });
});
