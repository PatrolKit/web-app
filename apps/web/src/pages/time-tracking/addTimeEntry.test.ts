import { describe, expect, it } from 'vitest';
import { ApiError } from '../../lib/api';
import type { PatrollerResponse, TimeEntryResponse } from '../../lib/api.types';
import { addEntryBody, addRefusal, canAdd, eventChoices, patrollerOptions, type AddTimeEntryForm } from './addTimeEntry';
import { formatDateTime } from './shared';

const form = (over: Partial<AddTimeEntryForm> = {}): AddTimeEntryForm => ({
  patrollerId: 'p', resortId: 'r', dutyType: 'patrol', dutyNote: '', specialEventId: '', clockIn: '2026-12-03T08:00', clockOut: '', ...over,
});

const entry = (over: Partial<TimeEntryResponse> = {}): TimeEntryResponse => ({
  id: 'e', orgId: 'o', resortId: 'r', resortName: 'Lodge', patrollerId: 'p', patrollerName: 'Ann Smith', patrolLevel: null,
  dutyType: 'patrol', dutyNote: null, specialEventId: null, specialEventName: null, clockInAt: '2026-12-03T13:00:00.000Z', clockOutAt: '2026-12-03T21:00:00.000Z',
  status: 'closed', closeReason: 'manual', flagged: false, edited: false, deletedAt: null, updatedAt: '', ...over,
});

describe('adding a time entry (Plan 61)', () => {
  it('needs a patroller, a resort and a clock-in', () => {
    expect(canAdd(form())).toBe(true);
    expect(canAdd(form({ patrollerId: '' }))).toBe(false);
    expect(canAdd(form({ resortId: '' }))).toBe(false);
    expect(canAdd(form({ clockIn: '' }))).toBe(false);
  });

  it('sends a whole entry with its clock-out, and a partial one without', () => {
    const whole = addEntryBody(form({ clockOut: '2026-12-03T16:00' }));
    expect(whole).toEqual({
      resortId: 'r', dutyType: 'patrol',
      clockInAt: new Date('2026-12-03T08:00').toISOString(),
      clockOutAt: new Date('2026-12-03T16:00').toISOString(),
    });
    expect(addEntryBody(form())).not.toHaveProperty('clockOutAt');
  });

  it('sends a note only for "other"', () => {
    expect(addEntryBody(form({ dutyType: 'other', dutyNote: ' Race crew ' })).dutyNote).toBe('Race crew');
    expect(addEntryBody(form({ dutyType: 'patrol', dutyNote: 'Race crew' }))).not.toHaveProperty('dutyNote');
    expect(addEntryBody(form({ dutyType: 'other', dutyNote: '  ' }))).not.toHaveProperty('dutyNote');
  });

  it('says why a partial entry that is too old is refused', () => {
    expect(addRefusal(new ApiError(400, 'Enter the whole shift', 'needs_clock_out')))
      .toBe('That shift’s automatic clock-out has passed. Add its clock-out too.');
  });

  it('names the entry an overlap runs into', () => {
    const closed = entry();
    expect(addRefusal(new ApiError(409, 'x', 'overlaps', { entry: closed })))
      .toBe(`That overlaps Ann Smith’s time entry at Lodge, ${formatDateTime(closed.clockInAt)}–${formatDateTime(closed.clockOutAt!)}.`);
    const open = entry({ clockOutAt: null, patrollerName: null });
    expect(addRefusal(new ApiError(409, 'x', 'overlaps', { entry: open })))
      .toBe(`That overlaps another of their time entries at Lodge, ${formatDateTime(open.clockInAt)}–still open.`);
  });

  it("falls back to the server's sentence, or a generic one", () => {
    expect(addRefusal(new ApiError(400, 'Clock-out must be after clock-in.'))).toBe('Clock-out must be after clock-in.');
    expect(addRefusal(new Error('network'))).toBe('That didn’t work. Try again.');
  });

  it('offers members only: no removed people or super admins, inactive ones labelled', () => {
    const p = (over: Partial<PatrollerResponse>): PatrollerResponse => ({
      id: 'x', orgId: 'o', firstName: 'A', lastName: 'B', displayName: 'A B', nspId: '', patrolLevel: null,
      email: null, phone: null, contactVerified: false, active: true, deletedAt: null, updatedAt: '', ...over,
    });
    const options = patrollerOptions([
      p({ id: 'on', displayName: 'Ann Smith', nspId: '100001' }),
      p({ id: 'off', displayName: 'Ben Ray', nspId: '100002', active: false }),
      p({ id: 'staff', displayName: 'Cy Lee', active: false }),
      p({ id: 'gone', displayName: 'Removed Member', active: false, deletedAt: '2026-12-01T00:00:00.000Z' }),
    ]);
    expect(options.map((o) => [o.value, o.sublabel])).toEqual([['on', '100001'], ['off', '100002 · Inactive'], ['staff', 'Inactive']]);
  });

  it('tags an entry only when an event is chosen (Plan 62)', () => {
    expect(addEntryBody(form({ specialEventId: 'race' })).specialEventId).toBe('race');
    expect(addEntryBody(form())).not.toHaveProperty('specialEventId');
  });

  it("offers current events, and keeps a retired one an entry already carries", () => {
    const ev = (id: string, retiredAt: string | null) => ({ id, name: id, retiredAt, entryCount: 0, updatedAt: '' });
    const all = [ev('race', null), ev('gala', '2026-12-01T00:00:00.000Z')];
    expect(eventChoices(all).map((e) => e.id)).toEqual(['race']);
    expect(eventChoices(all, 'gala').map((e) => e.id)).toEqual(['race', 'gala']);
  });
});
