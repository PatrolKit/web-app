import { ClockEventSchema, CreateSpecialEventSchema, MemberClockEventSchema, PatchSpecialEventSchema } from './time-clock.contracts';

const clockIn = { id: 'a', resortId: 'r', patrollerId: 'p', type: 'clock_in', dutyType: 'patrol', occurredAt: '2026-12-08T13:00:00Z' };
const clockOut = { id: 'b', resortId: 'r', patrollerId: 'p', type: 'clock_out', entryId: 'a', occurredAt: '2026-12-08T21:00:00Z' };

describe('special event contracts (Plan 62)', () => {
  it('lets a clock-in carry an event, and refuses one on a clock-out (R2)', () => {
    expect(ClockEventSchema.safeParse({ ...clockIn, specialEventId: 'race' }).success).toBe(true);
    expect(ClockEventSchema.safeParse({ ...clockOut, specialEventId: 'race' }).success).toBe(false);
    expect(MemberClockEventSchema.safeParse({ id: 'm', type: 'clock_in', resortId: 'r', dutyType: 'patrol', specialEventId: 'race' }).success).toBe(true);
    expect(MemberClockEventSchema.safeParse({ id: 'm', type: 'clock_out', entryId: 'a', specialEventId: 'race' }).success).toBe(false);
  });

  it('trims a name, and refuses an empty one or a patch that changes nothing', () => {
    expect(CreateSpecialEventSchema.parse({ name: '  Spring Race ' }).name).toBe('Spring Race');
    expect(CreateSpecialEventSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(PatchSpecialEventSchema.safeParse({}).success).toBe(false);
    expect(PatchSpecialEventSchema.safeParse({ retired: true }).success).toBe(true);
  });
});
