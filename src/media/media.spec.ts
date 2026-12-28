import { sniffMatches } from './media.controller';

describe('upload type sniffing', () => {
  it('accepts real PNG and JPEG headers', () => {
    expect(sniffMatches('image/png', Buffer.from('89504e470d0a1a0a0000', 'hex'))).toBe(true);
    expect(sniffMatches('image/jpeg', Buffer.from('ffd8ffe000104a464946', 'hex'))).toBe(true);
  });

  it('rejects a script renamed as an image', () => {
    expect(sniffMatches('image/png', Buffer.from('<script>alert(1)</script>'))).toBe(false);
    expect(sniffMatches('image/svg+xml', Buffer.from('<svg></svg>'))).toBe(false);
  });
});
