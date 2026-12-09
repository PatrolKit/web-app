import { ApiError } from '../../lib/api';
import type { PatrollerResponse, SpecialEventResponse, TimeEntryResponse } from '../../lib/api.types';
import { formatDateTime, fromLocalInput } from './shared';

/** What the Add time entry popover holds, as its inputs give it (Plan 61). */
export interface AddTimeEntryForm {
  patrollerId: string;
  resortId: string;
  dutyType: string;
  dutyNote: string;
  /** Empty for no event (Plan 62). */
  specialEventId: string;
  /** `datetime-local` values, in the browser's zone. */
  clockIn: string;
  /** Empty for a time entry that's still open. */
  clockOut: string;
}

/**
 * The patroller picker's choices. The roster route also returns tombstones, so iPads
 * learn who left: removed members, and every super admin (never on a roster). Those
 * aren't anyone's to add time for. Inactive patrollers stay, labelled, for backfilling.
 */
export function patrollerOptions(roster: PatrollerResponse[]) {
  return roster
    .filter((p) => !p.deletedAt)
    .map((p) => ({
      value: p.id,
      label: p.displayName,
      sublabel: [p.nspId, p.active ? '' : 'Inactive'].filter(Boolean).join(' · '),
      keywords: `${p.firstName} ${p.lastName} ${p.nspId}`,
    }));
}

/**
 * The events a time entry can be tagged with (Plan 62): the current ones, and the one it
 * already carries even if that's since been retired, so editing it doesn't lose it.
 */
export function eventChoices(all: SpecialEventResponse[], keepId: string | null = null) {
  return all.filter((e) => !e.retiredAt || e.id === keepId);
}

export const canAdd = (f: AddTimeEntryForm) => !!(f.patrollerId && f.resortId && f.clockIn);

/** The request body: a whole time entry, or one still open when there's no clock-out. */
export function addEntryBody(f: AddTimeEntryForm) {
  const note = f.dutyNote.trim();
  return {
    resortId: f.resortId,
    dutyType: f.dutyType,
    // The server refuses a note on any duty but "other".
    ...(f.dutyType === 'other' && note ? { dutyNote: note } : {}),
    ...(f.specialEventId ? { specialEventId: f.specialEventId } : {}),
    clockInAt: fromLocalInput(f.clockIn),
    ...(f.clockOut ? { clockOutAt: fromLocalInput(f.clockOut) } : {}),
  };
}

/** "Lodge, Dec 3, 8:00 AM–4:00 PM", or "…–still open". */
export function entryLine(e: Pick<TimeEntryResponse, 'resortName' | 'clockInAt' | 'clockOutAt'>): string {
  const out = e.clockOutAt ? formatDateTime(e.clockOutAt) : 'still open';
  return `${e.resortName ?? 'Unknown resort'}, ${formatDateTime(e.clockInAt)}–${out}`;
}

/** One line for a refusal, in the popover. */
export function addRefusal(err: unknown): string {
  if (!(err instanceof ApiError)) return 'That didn’t work. Try again.';
  if (err.code === 'needs_clock_out') return 'That shift’s automatic clock-out has passed. Add its clock-out too.';
  const entry = (err.details as { entry?: TimeEntryResponse } | undefined)?.entry;
  if (err.code === 'overlaps' && entry) {
    const whose = entry.patrollerName ? `${entry.patrollerName}’s time entry` : 'another of their time entries';
    return `That overlaps ${whose} at ${entryLine(entry)}.`;
  }
  return err.message;
}
