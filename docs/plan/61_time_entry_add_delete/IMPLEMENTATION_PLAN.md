# Plan 61 — Add and delete time entries on the website

A time clock admin (permission `time_tracking:manage`) can, from the Time Entries page:

1. **delete** a time entry, keeping an audit trail;
2. **add a full** time entry: patroller, resort, start and stop;
3. **add a partial** time entry: patroller, resort and start only, for someone on shift now.

Both actions open popovers in the Ski Swap style (`PayOnceDialog`, `CompDialog`).

**The server already does both.** Plan 59 added `POST …/time-clock/patrollers/:id/shifts`
(R8, E6, E7) and `DELETE …/time-clock/entries/:id`, and the any-source smoke covers them on
production. This plan is almost entirely web work.

**Ground rules:**
- There's no migration and no new route.
- Time tracking has no real entries yet, so nothing needs a backfill.
- UI text stays to one line, with any detail in a tooltip.
- Where there's a choice, take the smaller code.

---

## 1. What the server already guarantees

| Need | Server today (Plan 59) |
|---|---|
| **Audit trail on delete** | `remove()` sets aside every event of the shift (status `voided`, with a note naming the user), so nothing is erased. It also writes the audit action `time_clock.entry.removed`, with the shift as it was. The shift becomes a tombstone (`deletedAt`), so iPads drop it on their next sync. |
| **Full entry** | `addShift()` with `clockOutAt`. Refuses a time in the future, a stop before the start (400), and an overlap with another of their entries (409 `overlaps`, with that entry in `details.entry`). |
| **Partial entry** | `addShift()` without `clockOutAt`. Allowed only while the shift's sweep moment is still ahead. Otherwise it answers 400 `needs_clock_out`: a shift that old would be swept the moment it was made. An open shift overlaps everything after its start, so a second open entry is refused as `overlaps`. Once made, it's swept like any other open shift. |
| **Audit on add** | Audit action `time_clock.entry.added`. The entry is marked edited, so the "Edited" link and History show "Added by staff". |
| **Who** | Both routes need `time_tracking:manage`. The roster comes from `GET …/time-clock/patrollers` (`time_tracking:report`). |

**One server change:** both refusals say "her" (`'That overlaps another of her shifts…'`).
Make them neutral: "That overlaps another of their time entries." The server's other
messages say "shift", but these popovers say "time entry", like the rest of the page.

---

## 2. The web

### 2.1 `lib/api.ts`

Add three calls to `timeClock`:
- `patrollers(orgId)`: GET the roster, typed as `PatrollerResponse[]`;
- `addEntry(orgId, patrollerId, body)`: POST the shift, returning `TimeEntryResponse`;
- `deleteEntry(orgId, entryId)`: DELETE, which answers 204.

`ApiError` already carries `code` and `details`.

### 2.2 Add time entry: `AddTimeEntryDialog.tsx` (new)

- **Opening it:** an "Add time entry" button at the end of the page's toolbar, shown only
  with `canEdit`. It opens the popover, in the same frame as `PayOnceDialog`.
- **The popover:** title "Add time entry", with these fields:
  - **Patroller:** a `SearchableSelect` over the roster, searchable by name and NSP id.
    Inactive patrollers are listed too, with the sublabel "Inactive", for backfilling.
  - **Resort:** a select. It starts on the page's resort filter, or on the only resort if
    there's one.
  - **Duty:** patrol, training, instruction or other. It starts on patrol. A note field
    appears only for "other", since the server refuses a note otherwise.
  - **Clock in:** `datetime-local`, required. Times are read in the browser's zone, as Edit
    does (`fromLocalInput`).
  - **Clock out:** `datetime-local`, optional, with the hint "Leave empty if they're still on
    shift." Empty makes a **partial** entry, filled makes a **full** one.
- **The button:** "Add" stays disabled until there's a patroller, a resort and a clock-in,
  and while it's saving.
- **Refusals** show inside the popover, in one line, and the popover stays open so the
  admin can fix the entry:
  - `needs_clock_out`: "That shift's automatic clock-out has passed. Add its clock-out
    too."
  - `overlaps`: "That overlaps {name}'s time entry at {resort}, {in}–{out or 'still open'}.",
    built from `details.entry`.
  - Anything else: the server's message.
- **On success:** close the popover, refresh `time-clock/entries` and
  `time-clock/clocked-in`, and show a one-line confirmation above the table: "Added
  {name}'s time entry." The new entry may not match the current view (a partial entry isn't
  in "Still open"), so the confirmation is what tells the admin it worked.
- **The wording logic** goes in a small pure module, `addTimeEntry.ts`: the request body
  from the form, and the refusal sentence from an `ApiError`. That keeps it testable,
  since the web tests don't render components.

### 2.3 Delete time entry: `DeleteTimeEntryDialog.tsx` (new)

- **Opening it:** a "Delete" button in each row, after Edit, shown only with `canEdit`. It
  opens a small confirmation popover in the same frame.
- **The popover:**
  - Title: "Delete this time entry?"
  - Body, one line: "{name} at {resort}, {in}–{out or 'still open'}."
  - A muted line: "It's kept in the audit log."
- **The buttons:** Cancel and a red "Delete". On success, close the popover, refresh the
  same queries, and show "Deleted {name}'s time entry." A refusal shows inside the
  popover. A 404 means someone else already removed it, so the popover closes and the list
  refreshes.

### 2.4 Not in scope

- **A view of deleted entries.** The trail is kept (the set-aside events and the audit log
  entry), but nothing on the website lists deleted entries. That could come later.
- **Undo.** A deleted entry can't be restored from the website. An admin adds it again
  instead.
- **Adding a time entry from the Overview or a patroller's page.** Only the Time Entries
  page gets the button.

---

## 3. Tests

- **Web unit tests (`addTimeEntry.test.ts`):**
  - the body: full, partial, a note only for "other", times sent as ISO;
  - each refusal sentence: `needs_clock_out`, `overlaps` (with and without a clock-out),
    and the fallback.
- **API:** the reworded messages. Update any test or smoke that matches the old text
  (`grep` for "her shifts").
- **Smokes:** the any-source smoke already adds (E6) and removes (E7) on production.
  Nothing new is needed.
- **In the browser** (local dev server, signed in as `time-admin@example.com`):
  - add a full time entry;
  - add a partial one, and see it as clocked in on Overview;
  - add one that overlaps, and see the refusal;
  - add a partial one that's too old, and see the refusal;
  - delete one, and see its audit row and the set-aside events in the database.
  - Take screenshots of both popovers.

---

## Tasks

| # | Task |
|---|---|
| T1 | API: the neutral overlap message; update anything matching the old text |
| T2 | Web: the three calls in `lib/api.ts` |
| T3 | Web: `addTimeEntry.ts` and its tests |
| T4 | Web: `AddTimeEntryDialog.tsx`, plus the toolbar button and the confirmation line |
| T5 | Web: `DeleteTimeEntryDialog.tsx`, plus the row button |
| T6 | Run the web tests, typecheck and lint, then the API tests; check it in the browser |
| T7 | Deploy, run the any-source smoke on production, then merge into `company` |
