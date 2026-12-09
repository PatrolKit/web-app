# Plan 62 — Time entries tagged with a special event

Time entries are recorded against a resort. Sometimes patrollers work a **special event**
as well: a race, a fundraiser, a clinic. This plan lets a time entry carry an event as a
tag, so those hours can be told apart. The entry still belongs to its resort.

**The user's decisions (2026-12-08):**

| # | Decision |
|---|---|
| U1 | **An event is a tag, not a place.** It isn't tied to a resort. A time entry keeps its resort and may also be tagged with one event. |
| U2 | **An event is a name,** with nothing else to fill in. Finished events are retired by hand. |
| U3 | **The iPad picks or creates events; the website manages them.** On the iPad's administration screen, staff can set a special event *in addition to* the resort, picked from a dropdown or created new. While one is set, every time entry the iPad records is at its resort and tagged with the event. The website lists events so staff can rename or retire them. |
| U4 | **The phone and the website can tag a clock-in too,** not just an iPad. |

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
| R1 | **An event is a name in an org,** at no resort. Any resort's clock-in may carry any of the org's events. The resort still decides everything it does today: the time zone, sweeps, the auto clock-out, and reports by resort. |
| R2 | **An event is an attribute of a clock-in,** like its duty type. A clock-in may carry `specialEventId`, and the time entry it opens takes that event. A clock-out carries none. Staff can set, change or clear an entry's event, as they correct its duty type. |
| R3 | **Nothing else changes.** One shift at a time (Plan 59 R2): a clock-in tagged with an event while she's already on shift is a duplicate, as any clock-in is, and the shift keeps its own tag. The sweep, earliest close, duplicates and orphans are untouched. |
| R4 | **Names are unique among an org's current events,** ignoring case and surrounding spaces. Creating an event whose name is already current returns that event, so two iPads creating "Spring Race" get one event. Renaming to a current event's name is refused (409 `name_taken`). |
| R5 | **Retiring an event** hides it from every picker, and clears it from any iPad set to it. The iPad keeps its resort. Entries keep their tag. A clock-in tagged with a retired event is still accepted, because it was real (like Plan 59 R9). A retired event can be restored, which is what fixes a mistake. |
| R6 | **An iPad's event is a setting beside its resort,** on or off. While it's on, every clock-in the iPad records carries it. Creating an event, and setting or clearing the iPad's event, need a connection, as the resort does today (Plan 59 R11). |

---

## 2. Schema (one additive migration)

```prisma
model SpecialEvent {
  id        String    @id @default(cuid())
  orgId     String
  name      String    @db.VarChar(80)
  retiredAt DateTime?
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt

  org         Organization     @relation(...)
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
| `Device` | `specialEventId String?` (SetNull) | The event an iPad is set to (R6) |

R4's uniqueness is checked in code, inside the create transaction. MySQL has no partial
unique index for "among current events". The model is named `SpecialEvent` because
`TimeClockEvent` already means a clock-in or clock-out.

---

## 3. Server

### 3.1 The fold

`foldEvents` carries `specialEventId` from the opening clock-in onto the entry, as it does
`dutyType` and `dutyNote`. `entryChanges` compares it, and the recompute selects it.

**Shared vectors:** `tc-vectors.cjs` adds two cases:
- a tagged clock-in gives a tagged entry;
- a duplicate clock-in with a different tag leaves the shift's tag alone.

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
  `specialEventName`, so a client can show the tag without holding the event list.

**The event itself:**
- `SpecialEventResponse`: `{ id, name, retiredAt, entryCount, updatedAt }`. `entryCount` counts live
  entries, so staff see it before retiring.
- `CreateSpecialEventSchema`: `{ name }` (1–80 characters, trimmed).
- `PatchSpecialEventSchema`: `{ name?, retired? }`.

**The iPad's setting:**
- `SetDeviceSpecialEventSchema`: `{ specialEventId: string | null }`.
- `DeviceMeResponse` gains `specialEvent: { id, name } | null`, shaped like `resort`. The
  device list gains `specialEventName`, for the Tablets page.
- `PATCH devices/me/resort` is unchanged.

### 3.3 Routes

| Route | Who | Does |
|---|---|---|
| `GET orgs/:orgId/time-clock/special-events?retired=` | staff (`time_tracking:report`) and time clock iPads | Lists current events, or with `retired=true` all of them. |
| `POST orgs/:orgId/time-clock/special-events` | staff (`time_tracking:manage`) and time clock iPads | Creates an event, or returns the current one with that name (R4). |
| `PATCH orgs/:orgId/time-clock/special-events/:id` | staff (`time_tracking:manage`) | Renames, retires or restores an event (R4, R5). It's audited: `time_clock.special_event.created`, `.renamed`, `.retired` and `.restored`. |
| `PATCH devices/me/special-event` | time clock iPads | Sets `{ specialEventId }`, or clears it with `null`. A retired or unknown event gets 400. The resort is untouched. |
| `GET me/orgs/:orgId/time-clock/special-events` | a patroller | Current events, for the phone's picker (U4). |

### 3.4 Intake (`event.service.ts`, `member-clock.service.ts`, `addShift`, the correction)

A clock-in's `specialEventId` must name an event in the org. A retired event is still
accepted (R5).

An unknown id from an iPad is `rejected` with `unknown_special_event`, per event. From the
phone or staff it gets 400.

A correction re-sources the clock-in with the new tag, exactly as it does a new duty type.

### 3.5 Reports and lists

- **The entries list:** `listEntries` takes `specialEventId`.
- **The Hours report and its CSV:** take `specialEventId` as a filter.
- **The CSV:** each row stays one patroller, with no per-event columns. To see hours at an
  event, filter by it. The filter works across resorts, or with the resort filter.

---

## 4. Website

| Where | Change |
|---|---|
| **Time Tracking → Events tab** (new; `time_tracking:manage`; after Hours) | A table of name and number of entries, with a "Show retired" toggle. **Rename** and **Retire/Restore** open Ski Swap-style popovers. **Add event** (a name) is there too, so staff can make one ahead of time. |
| **Time entries** | An event filter beside the resort filter. The event's name as a tag in each row. |
| **Add time entry and Edit** | An optional **Event** select, listing current events. A retired event already on an entry still shows. |
| **Hours** | An event filter. |
| **Tablets** | Each time clock iPad shows its event, if it has one, beside its resort. |

---

## 5. Not in scope

- **A clock-in screen for patrollers on the website.** The member routes take an event
  (U4), but there's no website page for clocking in yet. The phone app is its client.
- **Event dates or locations** (U2).
- **Hours broken out by event in the CSV** (§3.5).

---

## 6. The iPad (handed to the iOS session)

| # | Requirement |
|---|---|
| E1 | **The administration screen:** below the resort setting, add a **Special event** setting, off by default. Turning it on shows a dropdown of current events and "New event…". New event asks for a name, then `POST`s it, which needs a connection. Picking one sends `PATCH devices/me/special-event { specialEventId }`. Turning it off sends `{ specialEventId: null }`. The resort setting is unchanged. |
| E2 | **Clock-ins:** while an event is set, every clock-in carries `specialEventId`, with the iPad's resort as always. Clock-outs carry no event. |
| E3 | **The board** shows the event's name as a tag on entries that have one (`specialEventName` from the walk), and the screen says when the iPad is tagging with an event. |
| E4 | **Retired while offline:** when `devices/me` comes back with `specialEvent: null` (R5), the iPad stops tagging. Pending clock-ins already tagged are still sent and accepted. |
| E5 | **The shared vectors:** copy the regenerated files. `ReferenceFold` carries `specialEventId` from the opening clock-in. |

---

## 7. Tests

**Unit:**
- the fold: an entry takes its opening clock-in's tag, and a duplicate's tag is ignored;
- the vectors;
- the contracts: an event on a clock-out is refused;
- R4: creating a current name returns it, ignoring case and spaces, and renaming onto one
  is 409;
- R5: retiring clears an iPad's event, leaves its resort, and keeps entries' tags.

**Smoke** (`smoke-time-clock-special-events.mjs`, new, against the smoke org):
- an iPad creates an event and sets it;
- clock-ins from it at its resort carry the tag, and the entry and the walk show it;
- an iPad at another resort, set to the same event, tags its entries too;
- a phone clock-in with an event works;
- staff set and clear an entry's tag, and the entries and Hours filters find it;
- retiring the event clears it from the iPads (their resorts unchanged), and a late
  clock-in tagged with the retired event is still accepted.

**Web:** helpers for the event select, and the browser check of every §4 change.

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
