/** The longest a time clock transaction may run. */
export const TX_TIMEOUT_MS = 20_000;

/**
 * How far before a delta walk began its `syncedAt` is set (Plan 60 S1).
 *
 * Prisma stamps `@updatedAt` when a write runs, inside its transaction, so a row stamped
 * before a walk starts but committed after it would fall behind that walk's `syncedAt`
 * and be skipped for good. Stepping back further than any transaction can run makes the
 * next walk return it.
 */
export const SYNC_MARGIN_MS = TX_TIMEOUT_MS + 10_000;

/** The `syncedAt` a delta walk that began at `start` returns. */
export function syncedAtFrom(start: Date): string {
  return new Date(start.getTime() - SYNC_MARGIN_MS).toISOString();
}
