import { diffRecords } from './audit.service';

describe('diffRecords', () => {
  it('records only changed fields and skips secrets', () => {
    const changes = diffRecords(
      { title: 'A', status: 'DRAFT', passwordHash: 'x', updatedAt: new Date(1) },
      { title: 'A', status: 'PUBLISHED', passwordHash: 'y', updatedAt: new Date(2) },
    );
    expect(changes).toEqual({ status: { from: 'DRAFT', to: 'PUBLISHED' } });
  });

  it('truncates long text', () => {
    const changes = diffRecords(null, { body: 'x'.repeat(1000) });
    expect((changes.body.to as string).length).toBeLessThan(310);
  });
});
