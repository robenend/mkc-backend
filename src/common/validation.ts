import { ArgumentsHost, BadRequestException, Catch, ExceptionFilter } from '@nestjs/common';
import { Response } from 'express';
import { z, ZodError, ZodTypeAny } from 'zod';

const blankToNull = (v: unknown) => (v === '' || v === undefined ? null : v);

/** Optional text; blank becomes null. */
export const optText = (max = 500) => z.preprocess(blankToNull, z.string().trim().max(max).nullable()).optional();
export const reqText = (max = 200) => z.string().trim().min(1, 'Required').max(max);
export const optEmail = () => z.preprocess(blankToNull, z.string().trim().email().max(200).nullable()).optional();
export const optDate = () => z.preprocess(blankToNull, z.coerce.date().nullable()).optional();
export const optId = () => z.preprocess(blankToNull, z.string().min(1).max(40).nullable()).optional();
export const optNumber = () => z.preprocess(blankToNull, z.coerce.number().finite().nullable()).optional();

/**
 * URLs stored in content are rendered as links and media sources, so only allow
 * http(s) URLs and site-relative paths. This blocks javascript:, data: and similar schemes.
 */
export const safeUrl = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => /^https?:\/\//i.test(v) || (v.startsWith('/') && !v.startsWith('//')), {
    message: 'Must be an http(s) URL or a site path starting with /',
  });
export const optUrl = () => z.preprocess(blankToNull, safeUrl.nullable()).optional();

export function parse<T extends ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  return schema.parse(input);
}

@Catch(ZodError)
export class ZodExceptionFilter implements ExceptionFilter {
  catch(error: ZodError, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const ex = new BadRequestException({
      statusCode: 400,
      message: 'Validation failed',
      issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    res.status(400).json(ex.getResponse());
  }
}

export function pageParams(query: Record<string, unknown>, defaultSize = 20, maxSize = 100) {
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(maxSize, Math.max(1, Number(query.pageSize) || defaultSize));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

/**
 * Column sorting from `?sort=field&dir=asc|desc`. Only fields in `allowed` are accepted (so clients
 * cannot sort on private columns); a dotted name sorts by a related record, e.g. "speaker.name".
 * Returns `fallback` when no valid sort is given. A final `id` key keeps page boundaries stable.
 */
export function sortParam(query: Record<string, unknown>, allowed: readonly string[], fallback: object | object[]): object[] {
  const field = str(query.sort);
  const base = Array.isArray(fallback) ? fallback : [fallback];
  if (!field || !allowed.includes(field)) return base;
  const dir = query.dir === 'desc' ? 'desc' : 'asc';
  const order = field.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), dir) as object;
  return [order, { id: 'asc' }];
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}
