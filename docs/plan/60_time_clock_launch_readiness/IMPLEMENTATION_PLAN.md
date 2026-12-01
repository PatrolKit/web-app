# Plan 60 — Time clock launch readiness

The server's answer to iOS Plan 45's request
(`patrolkit_ios/docs/plan/45_time_clock_launch_readiness/SERVER_REQUEST.md`). It covers three
cases that only the server can fix. Each one was checked against the code (build b05728f)
and is real. The user chose these fixes: S1 adds a margin, S2 flags the shift and nothing
more, and S3 uses the first instant after the gap.

**Ground rules:**
- There's no migration. Every change is code, and the fixes deploy once their tests pass.
- Time tracking isn't in real use yet, so a change to the fold may re-fold any existing
  entry, with no backfill.
- Take the smaller option wherever there's a choice (as in Plan 59).

---

## S1. A change saved during a delta walk can be skipped

**Cause.** A delta walk takes `syncedAt = now` before it reads. Prisma stamps `@updatedAt`
when the write runs, inside its transaction. A fold transaction may stamp a row at T1 and
commit at T3, and a walk may start at T2 in between. That walk doesn't see the row, and the
next walk asks for `updatedAt > T2`, so it skips the row for good. A fold transaction can
run for up to 20 seconds (`fold.service.ts`, `timeout: 20_000`), and so can the sweep's.

**Fix.** Return `syncedAt` 30 seconds earlier than the moment the walk began. The 30
seconds is longer than any transaction that stamps these rows. The iPad applies a repeated
row idempotently, so the overlap only costs a few re-sent rows.

- `time-clock/sync.util.ts` (new): `SYNC_MARGIN_MS = 30_000` and
  `syncedAtFrom(start: Date): string`. The constant is exported so tests can import it.
- `time-entry.service.ts`: `walk()` and the paged `list()` both return
  `syncedAtFrom(start)`.
- `patroller.service.ts`: the roster delta does the same. Its writes are shorter, but it's
  the same bug and the same one line.
- Raising a transaction timeout past 30 seconds also means raising the margin. A comment
  at `SYNC_MARGIN_MS` says so, and so does one at each `timeout:`.

**Tests.**
- **Unit:** a walk's `syncedAt` is the start minus 30 seconds, for both entries and
  patrollers.
- **Integration (local DB):** open a transaction that updates an entry and hold it. Run a
  walk and take its `syncedAt`. Commit. The next walk from that `syncedAt` returns the
  entry.

---

## S2. A wrong iPad clock goes into the hours unflagged

**Cause.** An iPad stamps `occurredAt` from its own clock and sends `clockSkewMs`, which it
measures against the server's `Date` header. The server stores the skew and never reads it.
It already refuses an event more than 24 hours in the future (`clock_implausible`), and
does nothing else.

**Fix: flag the shift.** A device event whose `|clockSkewMs|` is over 5 minutes is noted
`clock_skew`, and the shift it applies to is flagged for staff, the way a clock-in from an
inactive patroller already is. Stored times don't change, and nothing new is refused.

- `fold.service.ts`: add `clockSkew: 'clock_skew'` to `NOTE`, and
  `CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000`.
- `event.service.ts`, at intake: a `device` event over the tolerance gets
  `NOTE.clockSkew`. A `device_auto` event keeps `server_sweeps`, since it changes nothing.
  A clock-in that is both off the roster and skewed keeps `inactive_patroller`: both notes
  flag the shift, and an event holds one note.
- **The fold:**
  - A clock-in that opens a shift flags it when its note is `inactive_patroller` or
    `clock_skew`.
  - An applied clock-out noted `clock_skew` flags the shift.
  - An admin close still clears the flag, as it does today.
  - A skewed duplicate or orphan flags nothing, since it doesn't set the shift's times.

**The iPad's question.** No, the iPad shouldn't correct its own times. It sends what its
clock said, together with the skew it measured, and the server flags anything off by more
than the tolerance. Staff then fix that shift by hand. There's one rule, and it lives in
one place.

**Not doing.**
- Correcting the times (`occurredAt − clockSkewMs`).
- Any new refusal bound: today's 24-hour future limit stays as it is.
- A new label in the web history. A flagged shift already shows for review, and staff see
  each event's time.

**Tests.**
- **Fold unit tests:**
  - a skewed clock-in flags the shift;
  - a skewed applied clock-out flags it;
  - a skewed duplicate doesn't;
  - an admin close clears the flag.
- **Intake:**
  - +6 and −6 minutes are noted `clock_skew`;
  - +4 minutes, or no skew, gets no note;
  - `device_auto` stays `server_sweeps`;
  - off the roster and skewed stays `inactive_patroller`.
- **Shared vectors:** `tc-vectors.cjs` adds three fold cases: a skewed clock-in, a skewed
  clock-out, and a skewed duplicate.

---

## S3. A sweep time that falls in the spring-forward gap

**Cause.** On spring-forward night, local times from 02:00 to 02:59 don't exist. For a
02:30 policy in America/Denver, `instantForLocal` returns 01:30 MST, an hour before the
gap. iOS uses 03:00 MDT, the first instant after it. On fall-back night both pick the first
01:30 (MDT), so that night already agrees.

**Fix: one rule.** A local time that falls in a gap means the first instant after the gap.
The iPad doesn't change.

- `sweep.util.ts`, `instantForLocal`:
  - Run the two passes as today. If the result's local wall time is the one asked for,
    return it.
  - Otherwise the time is in a gap. Take the instant the earlier (pre-gap) offset gives,
    which falls after the transition. Then binary-search back, to the minute, for the
    first instant with the post-gap offset: that's the transition.
  - Add a comment stating the rule.
- Also correct the file's header comment, which predates Plan 59 and still says devices
  sweep.

**Tests.**
- **sweep.util unit tests:**
  - Denver, policy 02:30, a clock-in Saturday 2027-03-13 22:00 MST: swept at 2027-03-14
    03:00 MDT (09:00Z).
  - The same rule holds in New York.
  - The 4-hour rule still applies when it's earlier.
  - The fall-back night is unchanged.
- **Shared sweep vectors:** add those cases, for both zones, to `tc-vectors.cjs`, and
  regenerate `time-clock-sweep-vectors.json`.

---

## Tasks

| # | Task |
|---|---|
| T1 | S1: `sync.util.ts`, the walks use it, plus the unit and integration tests |
| T2 | S2: the note, intake, fold flag, plus the tests and fold vectors |
| T3 | S3: `instantForLocal` gap rule, plus the tests and sweep vectors; fix the header comment |
| T4 | Run the API unit tests, the vectors, the web tests, typecheck and lint, and the local time clock smokes (`smoke-time-clock.mjs`, `smoke-time-clock-any-source.mjs`) on port 4001 |
| T5 | Deploy. Run both time clock smokes on production, then merge into `company` |
| T6 | Tell the iOS session: the answers to S1–S3, the new vectors to copy, and "no correction on the iPad" |

None of T1–T3 depends on another.
