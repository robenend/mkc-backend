import { csrfMiddleware } from './csrf.middleware';

function run(method: string, path: string, header?: string) {
  const req: any = { method, path, header: (h: string) => (h === 'x-requested-with' ? header : undefined) };
  const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
  let passed = false;
  csrfMiddleware(req, res, () => { passed = true; });
  return { passed, status: res.statusCode };
}

describe('csrfMiddleware', () => {
  it('allows safe methods', () => expect(run('GET', '/api/v1/manage/sermons').passed).toBe(true));
  it('blocks writes without the header', () => expect(run('POST', '/api/v1/manage/sermons')).toEqual({ passed: false, status: 403 }));
  it('allows writes with the header', () => expect(run('PATCH', '/api/v1/manage/sermons/1', 'church-web').passed).toBe(true));
  it('exempts signed payment webhooks', () => expect(run('POST', '/api/v1/public/giving/webhook/chapa').passed).toBe(true));
});
