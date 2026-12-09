# Plan 62 — Time entries at special events

Time entries are recorded against a resort. Sometimes patrollers work a **special event**
instead: a race, a fundraiser, a clinic. This plan lets a time entry say which event it was
for, so those hours can be told apart.

**The user's decisions (2026-12-08):**

| # | Decision |
|---|---|
| U1 | **An event is held at a resort.** A time entry keeps its resort and may also name an event. |
| U2 | **An event is a name,** with nothing else to fill in. Finished events are retired by hand. |
| U3 | **The iPad picks or creates events; the website manages them.** On the iPad's administration screen, staff choose "Special Event", then pick an event from a dropdown or create a new one. The website lists events so staff can rename or retire them. |
| U4 | **The phone and the website can clock in to an event too,** not just an iPad. |

**Ground rules:**
- **The migration is additive:** a new table and nullable columns. It still needs the user's
  yes before it reaches production.
- **Time tracking has no real entries yet,** so there's no backfill.
- **Less logic wins.** Where there's a choice, take the smaller code (as in Plan 59).
- **iPad work:** the server and website come first. The iPad's part is handed to the iOS
  session as requirements (§6), the way Plan 59 was.

---

## 1. The rules

| # | Rule |
|---|---|
| R1 | **An event is a name at one resort,** in one org. Its resort is set when it's created and never changes. Its time zone is that resort's, so sweeps, the auto clock-out and reports work exactly as today. |
| R2 | **An event is an attribute of a clock-in,** like its duty type. A clock-in may carry `specialEventId`, and the time entry it opens takes that event. A clock-out carries none. Staff can correct an entry's event, as they correct its duty type. |
| R3 | **A clock-in's resort must be its event's resort.** Otherwise the clock-in is `rejected` with the note `event_resort_mismatch` (from an iPad), or refused with 400 (from the phone or staff). |
| R4 | **Nothing else changes.** One shift at a time (Plan 59 R2): a clock-in at an event while she's already on shift is a duplicate, as at any resort. The sweep, earliest close, duplicates and orphans are untouched. |
| R5 | **Names are unique among an org's current events,** ignoring case. Creating an event whose name is already current at the same resort returns that event, so two iPads creating "Spring Race" get one event. The same name at a different resort is refused (409 `name_taken`). |
| R6 | **Retiring an event** hides it from every picker, and moves any iPad set to it back to the event's resort, in plain resort mode. Entries keep their event. A clock-in naming a retired event is still accepted, because it was real (like Plan 59 R9). A retired event can be restored, which is what fixes a mistake. |
| R7 | **An iPad is set to a resort, or to an event.** Set to an event, its resort is the event's resort, and every clock-in it records carries the event. Creating an event, and changing the iPad's setting, both need a connection, as the resort does today (Plan 59 R11). |

---

## 2. Schema (one additive migration)

```prisma
model SpecialEvent {
  id        String    @id @default(cuid())
  orgId     String
  resortId  String
  name      String    @db.VarChar(80)
  retiredAt DateTime?
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  org         Organization     @relation(...)
  resort      Resort           @relation(...)
  timeEntries TimeEntry[]
  events      TimeClockEvent[]
  devices     Device[]

  @@index([orgId, retiredAt])
}
```

| Table | New column | Use |
|---|---|---|
| `TimeClockEvent` | `specialEventId String?` | Set on a clock-in (R2) |
| `TimeEntry` | `specialEventId String?` | Taken from the opening clock-in |
| `Device` | `specialEventId String?` (SetNull) | The event an iPad is set to (R7) |

R5's uniqueness is checked in code, inside the create transaction. MySQL has no partial
unique index for "among current events". The model is named `SpecialEvent` because
`TimeClockEvent` already means a clock-in or clock-out.

---

## 3. Server

### 3.1 The fold

`foldEvents` carries `specialEventId` from the opening clock-in onto the entry, as it does
`dutyType` and `dutyNote`. `entryChanges` compares it, and the recompute selects it.

**Shared vectors:** `tc-vectors.cjs` adds two cases:
- a clock-in with an event gives an entry with that event;
- a duplicate clock-in with a different event leaves the shift's event alone.

Regenerate the vectors. The iPad's `ReferenceFold` must follow (§6).

### 3.2 Contracts

**Clock events:**
- `ClockEventSchema` (iPad): optional `specialEventId` on a clock-in, refused on a
  clock-out.
- `MemberClockEventSchema` (phone and web): the same.
- `AddShiftSchema` and `PatchTimeEntrySchema` (staff): optional `specialEventId`, nullable on
  a patch to clear it.

**Responses:**
- `TimeEntryResponse` and the patroller log's events: `specialEventId` and
  `specialEventName`, so a client can show the event without holding the event list.

**The event itself:**
- `SpecialEventResponse`: `{ id, resortId, resortName, name, retiredAt, updatedAt }`.
- `CreateSpecialEventSchema`: `{ name (1–80, trimmed), resortId }`.
- `PatchSpecialEventSchema`: `{ name?, retired? }`.

**The iPad's setting:** `RebindDeviceSchema` becomes `{ resortId } | { specialEventId }`,
built as one object with a refine (a union can't be a DTO; Plan 59). `DeviceMeResponse`
gains `specialEventId` and `specialEventName`.

### 3.3 Routes

| Route | Who | Does |
|---|---|---|
| `GET orgs/:orgId/time-clock/special-events?retired=` | staff (`time_tracking:report`) and time clock iPads | Lists current events, or with `retired=true` all of them. |
| `POST orgs/:orgId/time-clock/special-events` | staff (`time_tracking:manage`) and time clock iPads | Creates an event (R5). An iPad may create one only at a resort of its org. |
| `PATCH orgs/:orgId/time-clock/special-events/:id` | staff (`time_tracking:manage`) | Renames, retires or restores an event (R5, R6). It's audited: `time_clock.special_event.created`, `.renamed`, `.retired` and `.restored`. |
| `PATCH devices/me/resort` | time clock iPads | Takes `{ resortId }` as today, or `{ specialEventId }`, which sets the device's resort to the event's resort. A retired or unknown event gets 400. |
| `GET me/orgs/:orgId/time-clock/special-events` | a patroller | Current events, for the phone's picker (U4). |

### 3.4 Intake (`event.service.ts`, `member-clock.service.ts`, `addShift`, the correction)

A clock-in's `specialEventId` must name an event in the org. Then:
- if the event's resort differs from the clock-in's resort, R3 applies;
- if the event is retired, the clock-in is still accepted (R6).

An unknown id from an iPad is `rejected` with `unknown_special_event`, per event. From the
phone or staff it gets 400.

A correction re-sources the clock-in with the new event, exactly as it does a new duty
type.

### 3.5 Reports and lists

- **The entries list:** `listEntries` takes `specialEventId`.
- **The Hours report and its CSV:** take `specialEventId` as a filter.
- **The CSV:** each row stays one patroller, with no per-event columns. To see hours at an
  event, filter by it.

---

## 4. Website

| Where | Change |
|---|---|
| **Time Tracking → Events tab** (new; `time_tracking:manage`; after Hours) | A table of name, resort and number of entries, with a "Show retired" toggle. **Rename** and **Retire/Restore** open Ski Swap-style popovers. **Add event** (name and resort) is there too, so staff can make one ahead of time. |
| **Time entries** | An event filter beside the resort filter. The event's name under the resort in each row. |
| **Add time entry and Edit** | An optional **Event** select, listing the current events at the chosen resort. Changing the resort clears it. |
| **Hours** | An event filter. |
| **Tablets** | Each time clock iPad shows "Resort" or "Event: {name}". |

---

## 5. Not in scope

- **A clock-in screen for patrollers on the website.** The member routes take an event
  (U4), but there's no website page for clocking in yet. The phone app is its client.
- **Event dates, addresses, or moving an event to another resort** (U2, R1).
- **Hours broken out by event in the CSV** (§3.5).

---

## 6. The iPad (handed to the iOS session)

| # | Requirement |
|---|---|
| E1 | **The administration screen:** next to the resort setting, offer "Special Event". Choosing it shows a dropdown of current events, each with its resort name, and "New event…". New event asks for a name and a resort (starting on the iPad's resort), then `POST`s it, which needs a connection. Picking one sends `PATCH devices/me/resort { specialEventId }`. Choosing a resort again sends `{ resortId }` as today. |
| E2 | **Clock-ins:** set to an event, every clock-in carries `specialEventId` and the event's resort. Clock-outs carry no event. |
| E3 | **The board** shows the event's name on entries that have one (`specialEventName` from the walk), and the screen says which event the iPad is set to. |
| E4 | **Retired while offline:** when `devices/me` comes back without the event (R6), the iPad is in resort mode at that resort. Pending clock-ins naming the event are still sent and accepted. |
| E5 | **The shared vectors:** copy the regenerated files. `ReferenceFold` carries `specialEventId` from the opening clock-in. |

---

## 7. Tests

**Unit:**
- the fold: an entry takes its opening clock-in's event, and a duplicate's event is ignored;
- the vectors;
- the contracts: an event on a clock-out is refused;
- R5: same name, same resort returns the existing event; same name, another resort is 409;
- R6: retiring clears an iPad's event and keeps entries' events.

**Smoke** (`smoke-time-clock-special-events.mjs`, new, against the smoke org):
- an iPad creates an event and sets itself to it;
- a clock-in from it carries the event, and the entry and the walk show it;
- a clock-in whose resort isn't its event's is `rejected`;
- a phone clock-in at an event works;
- staff correct an entry's event, and the entries and Hours filters find it;
- retiring the event moves the iPad back to its resort, and a late clock-in naming the
  retired event is still accepted.

**Web:** helpers for the event select (current events at the chosen resort; changing the
resort clears it), and the browser check of every §4 change.

---

## Tasks

| # | Task |
|---|---|
| T1 | Schema and migration (§2). Ask the user before it reaches production. |
| T2 | The fold, the vectors and the contracts (§3.1, §3.2) |
| T3 | Event routes, the device setting and intake (§3.3, §3.4) |
| T4 | List and report filters (§3.5) |
| T5 | Website: the Events tab, the filters, the selects and Tablets (§4) |
| T6 | Tests and smokes, locally (§7) |
| T7 | Deploy (with the user's yes for the migration), and run the smokes on production |
| T8 | Hand §6 to the iOS session, as a new iOS plan |
