import { Prisma } from '@prisma/client';

/** The longest a time clock transaction may run. */
export const TX_TIMEOUT_MS = 20_000;

/**
 * Every transaction that folds a patroller's log. READ COMMITTED, because the fold reads
 * the log after it takes the patroller's lock, and must see every event committed before
 * then. Under MySQL's REPEATABLE READ, a transaction that has already read or written
 * (a sweep's insert, say) keeps the snapshot from before it waited, and would fold
 * without a clock-out that landed meanwhile, with nothing left to fold again.
 */
export const TX_OPTIONS = {
  timeout: TX_TIMEOUT_MS,
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
} as const;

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
