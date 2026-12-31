import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, of, tap } from 'rxjs';

/** How long a public response counts as fresh. Content edits clear the cache straight away. */
const TTL_MS = 60_000;
/**
 * After TTL_MS an entry is still served (instantly) for up to STALE_MS while a fresh copy is fetched in
 * the background, so visitors almost never wait on the database. Scheduled posts therefore appear within
 * about a minute of the first visit after their publish time.
 */
const STALE_MS = 24 * 3600_000;
const MAX_ENTRIES = 500;

/** Public GET endpoints that must never be cached (personal or per-visitor data). */
const UNCACHED_PUBLIC = [/^\/api\/v1\/public\/giving\//, /^\/api\/v1\/public\/submissions/];

/**
 * In-memory cache for public website responses, so repeat visits and reloads do not wait on the
 * database. Any successful write (POST/PUT/PATCH/DELETE) clears it, so staff edits show at once.
 * Also sets Cache-Control: public data may be revalidated with ETags; management and auth
 * responses are never stored by browsers or proxies.
 */
@Injectable()
export class ResponseCacheInterceptor implements NestInterceptor {
  private readonly log = new Logger('ResponseCache');
  private readonly cache = new Map<string, { at: number; body: unknown }>();
  /** Keys being refreshed in the background, so one refresh runs per key at a time. */
  private readonly refreshing = new Set<string>();
  /** Bumped on every clear(): a background refresh that started before a write must not store old data. */
  private generation = 0;

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const path = req.path;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (/^\/api\/v1\/manage\/translations\/.+\/suggest$/.test(path)) return next.handle(); // saves nothing
      if (path === '/api/v1/public/seen') return next.handle(); // counting a visit changes nothing visitors see
      if (path.startsWith('/api/v1/learn/')) return next.handle(); // a student's own progress, never on the public site
      return next.handle().pipe(tap(() => this.clear()));
    }

    const isPublic = path.startsWith('/api/v1/public/') && !UNCACHED_PUBLIC.some((r) => r.test(path));
    if (!isPublic) {
      res.setHeader('Cache-Control', 'no-store, private');
      return next.handle();
    }

    // Browsers revalidate every time (cheap: Express answers 304 when the ETag matches).
    res.setHeader('Cache-Control', 'no-cache');
    const key = req.originalUrl;
    const hit = this.cache.get(key);
    const age = hit ? Date.now() - hit.at : Infinity;
    if (hit && age < TTL_MS) {
      res.setHeader('X-Cache', 'HIT');
      return of(hit.body);
    }
    if (hit && age < STALE_MS) {
      // Serve the previous copy now; refresh it for the next visitor.
      res.setHeader('X-Cache', 'STALE');
      if (!this.refreshing.has(key)) {
        this.refreshing.add(key);
        const gen = this.generation;
        next.handle().subscribe({
          next: (body) => gen === this.generation && this.store(key, body),
          error: (err: unknown) => {
            this.refreshing.delete(key);
            this.log.warn(`Background refresh of ${key} failed: ${(err as Error)?.message ?? err}`);
          },
          complete: () => this.refreshing.delete(key),
        });
      }
      return of(hit.body);
    }
    res.setHeader('X-Cache', 'MISS');
    const gen = this.generation;
    return next.handle().pipe(tap((body) => gen === this.generation && this.store(key, body)));
  }

  private store(key: string, body: unknown) {
    this.cache.delete(key); // re-insert so the oldest entries are evicted first
    if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { at: Date.now(), body });
  }

  clear() {
    this.generation++;
    this.cache.clear();
  }
}
