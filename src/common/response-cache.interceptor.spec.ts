import { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { ResponseCacheInterceptor } from './response-cache.interceptor';

function ctx(method: string, url: string) {
  const headers: Record<string, string> = {};
  const req = { method, path: url.split('?')[0], originalUrl: url };
  const res = { setHeader: (k: string, v: string) => (headers[k] = v) };
  const context = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  return { context, headers };
}

function handler(body: unknown) {
  const calls = { n: 0 };
  const next: CallHandler = { handle: () => { calls.n++; return of(body); } };
  return { next, calls };
}

describe('ResponseCacheInterceptor', () => {
  it('serves repeat public GETs from memory', async () => {
    const i = new ResponseCacheInterceptor();
    const h = handler({ items: [1] });
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/sermons?page=1').context, h.next));
    const second = ctx('GET', '/api/v1/public/sermons?page=1');
    expect(await lastValueFrom(i.intercept(second.context, h.next))).toEqual({ items: [1] });
    expect(h.calls.n).toBe(1);
    expect(second.headers['X-Cache']).toBe('HIT');
  });

  it('keys on the full URL including the query', async () => {
    const i = new ResponseCacheInterceptor();
    const h = handler({});
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/sermons?page=1').context, h.next));
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/sermons?page=2').context, h.next));
    expect(h.calls.n).toBe(2);
  });

  it('clears everything after a successful write', async () => {
    const i = new ResponseCacheInterceptor();
    const h = handler({});
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/home').context, h.next));
    await lastValueFrom(i.intercept(ctx('PATCH', '/api/v1/manage/sermons/x').context, handler({}).next));
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/home').context, h.next));
    expect(h.calls.n).toBe(2);
  });

  it('never caches management or receipt responses, and marks management no-store', async () => {
    const i = new ResponseCacheInterceptor();
    for (const url of ['/api/v1/manage/dashboard', '/api/v1/public/giving/receipt/abc']) {
      const h = handler({});
      const c = ctx('GET', url);
      await lastValueFrom(i.intercept(c.context, h.next));
      await lastValueFrom(i.intercept(ctx('GET', url).context, h.next));
      expect(h.calls.n).toBe(2);
      if (url.includes('/manage/')) expect(c.headers['Cache-Control']).toBe('no-store, private');
    }
  });

  it('serves an expired entry at once and refreshes it in the background', async () => {
    jest.useFakeTimers({ now: 0 });
    try {
      const i = new ResponseCacheInterceptor();
      let version = 1;
      const calls = { n: 0 };
      const next: CallHandler = { handle: () => { calls.n++; return of({ v: version }); } };
      await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/home').context, next));
      version = 2;
      jest.setSystemTime(61_000); // past the fresh window
      const stale = ctx('GET', '/api/v1/public/home');
      expect(await lastValueFrom(i.intercept(stale.context, next))).toEqual({ v: 1 });
      expect(stale.headers['X-Cache']).toBe('STALE');
      expect(calls.n).toBe(2); // refreshed in the background
      const fresh = ctx('GET', '/api/v1/public/home');
      expect(await lastValueFrom(i.intercept(fresh.context, next))).toEqual({ v: 2 });
      expect(fresh.headers['X-Cache']).toBe('HIT');
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not keep a background refresh that started before a write', async () => {
    const i = new ResponseCacheInterceptor();
    const h = handler({ v: 1 });
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/home').context, h.next));
    i.clear();
    await lastValueFrom(i.intercept(ctx('GET', '/api/v1/public/home').context, h.next));
    expect(h.calls.n).toBe(2);
  });
});
