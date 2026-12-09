import { SYNC_MARGIN_MS, syncedAtFrom, TX_TIMEOUT_MS } from './sync.util';
import { TimeEntryService } from './time-entry.service';

describe('sync margin (Plan 60 S1)', () => {
  it('steps back further than any transaction can run', () => {
    expect(SYNC_MARGIN_MS).toBeGreaterThan(TX_TIMEOUT_MS);
    expect(syncedAtFrom(new Date('2026-12-01T12:00:30.000Z'))).toBe('2026-12-01T12:00:00.000Z');
  });

  it("a walk's syncedAt lets the next walk see a row stamped before it and committed after", async () => {
    const prisma = {
      timeEntry: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    const service = new TimeEntryService(prisma as never, {} as never, {} as never, {} as never);

    // A fold stamps the row at T1 and commits 20s later; the walk starts at T2, in between.
    const stampedAt = new Date();
    const page = (await service.list('org', { walk: true } as never)) as { syncedAt: string };

    // The next walk asks for updatedAt > syncedAt, which T1 satisfies.
    expect(new Date(page.syncedAt).getTime()).toBeLessThan(stampedAt.getTime());
    expect(Date.now() - new Date(page.syncedAt).getTime()).toBeGreaterThanOrEqual(SYNC_MARGIN_MS);
  });
});
