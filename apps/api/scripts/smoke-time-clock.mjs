// Walks the time clock's pipeline end to end against a running API and a real
// database (Plan 55): terminals submit clock events, the server folds them into
// entries, staff correct and reopen them, and what a terminal may not say is
// refused.
//
//   PORT=4001 node apps/api/dist/src/main.js &
//   node apps/api/scripts/smoke-time-clock.mjs
//
// Everything lives in the smoke org and is removed on the way out. Patrollers
// are people, and people are global, so they carry @patrolkit.invalid
// addresses and are deleted by them.

import { PrismaClient } from '@prisma/client';
import { createId } from '@paralleldrive/cuid2';
import { randomUUID } from 'crypto';

import { smokeOrg, smokeStaff, smokeSession } from './_fixture.mjs';

const prisma = new PrismaClient();
const BASE = process.env.SMOKE_BASE ?? 'http://localhost:4001/api/v1';
const unwrap = async (r) => { const b = await r.json(); return b && b.success && 'data' in b ? b.data : b; };
let failures = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
};

const PREFIX = 'Clock smoke';
const MAIL = (n) => `clock-smoke-${n}@patrolkit.invalid`;

const org = await smokeOrg(prisma);

// ─── Fixtures ────────────────────────────────────────────────────────────────

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { startsWith: 'clock-smoke-' } }, select: { id: true } });
  const profiles = await prisma.patrollerProfile.findMany({
    where: { membership: { userId: { in: users.map((u) => u.id) } } },
    select: { id: true },
  });
  const ids = profiles.map((p) => p.id);
  await prisma.timeClockEvent.deleteMany({ where: { patrollerId: { in: ids } } });
  await prisma.timeEntry.deleteMany({ where: { patrollerId: { in: ids } } });
  await prisma.patrollerProfile.deleteMany({ where: { id: { in: ids } } });
  await prisma.membership.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } });
  await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
  await prisma.device.deleteMany({ where: { orgId: org.id, name: { startsWith: PREFIX } } });
  await prisma.resort.deleteMany({ where: { orgId: org.id, name: { startsWith: PREFIX } } });
}
await cleanup();

await prisma.orgModule.upsert({
  where: { orgId_moduleKey: { orgId: org.id, moduleKey: 'time_tracking' } },
  update: { enabled: true },
  create: { id: createId(), orgId: org.id, moduleKey: 'time_tracking', enabled: true, enabledAt: new Date() },
});
const lodge = await prisma.resort.create({
  data: { id: createId(), orgId: org.id, name: `${PREFIX} lodge`, timeZone: 'America/New_York', updatedAt: new Date() },
});
const summit = await prisma.resort.create({
  data: { id: createId(), orgId: org.id, name: `${PREFIX} summit`, timeZone: 'America/New_York', updatedAt: new Date() },
});
// The server sweeps (Plan 59 R5). Its sweep time is put 12 hours from now, so the last 12
// hours' clock-ins are never swept, and older ones are, whatever time the smoke runs.
const sweepTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  .format(new Date(Date.now() + 12 * 3600_000));
await prisma.timeClockSettings.upsert({
  where: { orgId: org.id },
  update: { autoCloseLocalTime: sweepTime, autoCloseAfterHours: 4 },
  create: { id: createId(), orgId: org.id, autoCloseLocalTime: sweepTime, autoCloseAfterHours: 4 },
});

const { user: staff } = await smokeStaff(prisma, org, [
  'time_tracking:report', 'time_tracking:manage', 'time_tracking:admin', 'ski_swap:admin', 'org:manage',
  'users:read', 'users:invite', 'users:manage',
]);
const staffToken = await smokeSession(prisma, BASE, staff, unwrap);
const H = { authorization: `Bearer ${staffToken}`, 'content-type': 'application/json' };

async function terminal(name, resortId) {
  const made = await fetch(`${BASE}/orgs/${org.id}/devices`, {
    method: 'POST', headers: H,
    body: JSON.stringify({ name: `${PREFIX} ${name}`, role: 'time_clock.terminal', resortId }),
  }).then(unwrap);
  const tok = await fetch(`${BASE}/auth/device/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId: made.clientId, clientSecret: made.clientSecret }),
  }).then(unwrap);
  return { id: made.id, H: { authorization: `Bearer ${tok.accessToken}`, 'content-type': 'application/json' } };
}
const termA = await terminal('A', lodge.id);
const termB = await terminal('B', lodge.id);

let nsp = 0;
// Patrollers are members (Plan 57): added on Members, and on the clock by being one.
async function patroller(first) {
  nsp++;
  const m = await fetch(`${BASE}/orgs/${org.id}/members`, {
    method: 'POST', headers: H,
    body: JSON.stringify({
      firstName: first, lastName: 'Smoke', nspId: `CLKSMOKE${nsp}${Date.now() % 100000}`,
      email: MAIL(`${first.toLowerCase()}-${nsp}`), patrolLevel: 'Senior', permissions: [],
    }),
  }).then(unwrap);
  if (!m.membershipId) throw new Error(`could not add member: ${JSON.stringify(m)}`);
  const record = await prisma.patrollerProfile.findUnique({ where: { membershipId: m.membershipId } });
  return { id: record.id, userId: m.userId };
}

const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const clockIn = (p, at, opts = {}) => ({
  id: randomUUID(), resortId: lodge.id, patrollerId: p.id, type: 'clock_in', dutyType: 'patrol', occurredAt: at, ...opts,
});
// Every clock-out names its shift (Plan 59 R3).
const clockOut = (p, at, entryId, opts = {}) => ({
  id: randomUUID(), resortId: lodge.id, patrollerId: p.id, type: 'clock_out', occurredAt: at, entryId, ...opts,
});
const submit = (term, events) => fetch(`${BASE}/orgs/${org.id}/time-clock/events`, {
  method: 'POST', headers: term.H, body: JSON.stringify({ events }),
}).then(unwrap);
const entriesOf = (p) => prisma.timeEntry.findMany({ where: { patrollerId: p.id }, orderBy: { clockInAt: 'asc' } });
const patchEntry = (id, body) => fetch(`${BASE}/orgs/${org.id}/time-clock/entries/${id}`, {
  method: 'PATCH', headers: H, body: JSON.stringify(body),
});

// ─── Clock in, clock out, and retry ──────────────────────────────────────────

const jane = await patroller('Jane');
const janeIn = clockIn(jane, hoursAgo(8));
const batch = [janeIn, clockOut(jane, hoursAgo(2), janeIn.id)];
const first = await submit(termA, batch);
ok('a clock-in and clock-out are both applied',
   first.results?.every((r) => r.status === 'applied'), JSON.stringify(first.results));
const retry = await submit(termA, batch);
ok('a retry of the same batch answers the same', JSON.stringify(retry.results) === JSON.stringify(first.results));
const janeEntries = await entriesOf(jane);
ok('and leaves exactly one closed entry',
   janeEntries.length === 1 && janeEntries[0].status === 'closed' && janeEntries[0].closeReason === 'manual',
   JSON.stringify(janeEntries.map((s) => [s.status, s.closeReason])));
ok('which knows the event that closed it (D1)', janeEntries[0]?.closeEventId === batch[1].id, janeEntries[0]?.closeEventId);

// ─── Out of order ────────────────────────────────────────────────────────────

const john = await patroller('John');
const morning = clockIn(john, hoursAgo(9));
const afternoon = clockOut(john, hoursAgo(3), morning.id);
const early = await submit(termB, [afternoon]);
ok('an afternoon clock-out ahead of its clock-in is an orphan for now',
   early.results?.[0]?.status === 'orphan', JSON.stringify(early.results));
await submit(termA, [morning]);
const johnEntries = await entriesOf(john);
ok('and the morning clock-in arriving later closes the day anyway',
   johnEntries.length === 1 && johnEntries[0].status === 'closed' && johnEntries[0].closeEventId === afternoon.id);
const healed = await prisma.timeClockEvent.findUnique({ where: { id: afternoon.id } });
ok('the clock-out is applied once the fold sees both', healed?.status === 'applied', healed?.status);

// ─── D1: correcting an open entry moves nothing else ─────────────────────────

const maria = await patroller('Maria');
const yesterdayIn = clockIn(maria, hoursAgo(30));
const yesterdayOut = clockOut(maria, hoursAgo(24), yesterdayIn.id);
const todayIn = clockIn(maria, hoursAgo(4));
await submit(termA, [yesterdayIn, yesterdayOut, todayIn]);
const fixAt = hoursAgo(1);
const corrected = await patchEntry(todayIn.id, { clockOutAt: fixAt });
ok('staff can close an open entry', corrected.status === 200, String(corrected.status));
const mariaEntries = await entriesOf(maria);
const [yesterday, today] = mariaEntries;
ok("and yesterday's clock-out is where it was (the D1 regression)",
   yesterday?.clockOutAt?.toISOString() === yesterdayOut.occurredAt,
   `${yesterday?.clockOutAt?.toISOString()} vs ${yesterdayOut.occurredAt}`);
ok("today's entry is closed by an admin, at the time given",
   today?.status === 'closed' && today?.closeReason === 'admin' && today?.clockOutAt?.toISOString() === fixAt,
   `${today?.closeReason} ${today?.clockOutAt?.toISOString()}`);

// ─── D2: a reopened entry stays open; only the server sweeps (Plan 59 R5) ────

const chen = await patroller('Chen');
// Long enough ago that its sweep moment has passed, wherever the server's clock is.
const chenIn = clockIn(chen, hoursAgo(30));
const deviceAuto = clockOut(chen, hoursAgo(26), chenIn.id, { id: `auto:${chenIn.id}`, source: 'device_auto' });
const autoSent = await submit(termA, [chenIn, deviceAuto]);
ok("an iPad's own auto clock-out is kept and changes nothing",
   autoSent.results?.[1]?.status === 'orphan' && autoSent.results?.[1]?.note === 'server_sweeps', JSON.stringify(autoSent.results));
const auto = { id: `sweep:${chenIn.id}:1` };
const autoClosed = (await entriesOf(chen))[0];
ok('the server sweeps the forgotten shift, flagged',
   autoClosed?.closeReason === 'auto' && autoClosed?.flagged === true && autoClosed?.closeEventId === auto.id,
   `${autoClosed?.closeReason} ${autoClosed?.closeEventId}`);

const reopened = await patchEntry(chenIn.id, { clockOutAt: null });
ok('staff can reopen it', reopened.status === 200, String(reopened.status));
const voided = await prisma.timeClockEvent.findUnique({ where: { id: auto.id } });
ok('which sets the close aside rather than deleting it', voided?.status === 'voided', voided?.status);

const late = await submit(termB, [deviceAuto]);
// Reopening set aside every close of the shift, the iPad's ignored one included.
ok("a second terminal's late auto close is answered as held",
   late.results?.[0]?.status === 'voided', JSON.stringify(late.results));
const stillOpen = (await entriesOf(chen))[0];
ok('and the entry stays open', stillOpen?.status === 'open', stillOpen?.status);

const closedAgain = await patchEntry(chenIn.id, { clockOutAt: hoursAgo(5) });
const reclosed = (await entriesOf(chen))[0];
ok('closing it again is an admin close, not a revived auto one',
   closedAgain.status === 200 && reclosed?.status === 'closed' && reclosed?.closeEventId === `admin-close:${chenIn.id}`
     && reclosed?.flagged === false,
   `${reclosed?.status} ${reclosed?.closeEventId} flagged=${reclosed?.flagged}`);
const reopenedTwice = await patchEntry(chenIn.id, { clockOutAt: null });
const closedThrice = await patchEntry(chenIn.id, { clockOutAt: hoursAgo(4) });
const third = (await entriesOf(chen))[0];
ok('and a second reopen and close reuses that one rather than colliding with it',
   reopenedTwice.status === 200 && closedThrice.status === 200 && third?.closeEventId === `admin-close:${chenIn.id}`
     && third?.status === 'closed',
   `${reopenedTwice.status} ${closedThrice.status} ${third?.closeEventId}`);

// ─── D3: a device speaks only for itself ─────────────────────────────────────

const aisha = await patroller('Aisha');
const claimsAdmin = clockIn(aisha, hoursAgo(2), { source: 'admin' });
const refused = await submit(termA, [claimsAdmin]);
ok('an admin event from a device is refused',
   refused.results?.[0]?.status === 'rejected' && refused.results?.[0]?.note === 'source_not_allowed',
   JSON.stringify(refused.results));
ok('and never stored', !(await prisma.timeClockEvent.findUnique({ where: { id: claimsAdmin.id } })));

const spoof = clockIn(aisha, hoursAgo(2), { deviceId: termB.id });
await submit(termA, [spoof]);
const spoofed = await prisma.timeClockEvent.findUnique({ where: { id: spoof.id } });
ok("a device's claim to be another device is ignored", spoofed?.deviceId === termA.id, spoofed?.deviceId);
ok('and where it stood is recorded (D4)', spoofed?.deviceResortId === lodge.id, spoofed?.deviceResortId);

const elsewhere = clockOut(aisha, hoursAgo(1), spoof.id, { resortId: summit.id });
await submit(termA, [elsewhere]);
const mismatch = await prisma.timeClockEvent.findUnique({ where: { id: elsewhere.id } });
ok('an event for another resort is accepted, with the mismatch on record',
   mismatch?.status === 'applied' && mismatch?.resortId === summit.id && mismatch?.deviceResortId === lodge.id);

// ─── Batches ─────────────────────────────────────────────────────────────────

const tom = await patroller('Tom');
const twice = clockIn(tom, hoursAgo(3));
const doubled = await submit(termA, [twice, twice]);
ok('the same id twice in one batch gets one answer, and no error',
   doubled.results?.length === 1 && doubled.results[0].status === 'applied', JSON.stringify(doubled));

const future = clockIn(tom, new Date(Date.now() + 3 * 24 * 3600_000).toISOString());
const fromTheFuture = await submit(termA, [future]);
ok('an event days in the future is refused as a bad clock',
   fromTheFuture.results?.[0]?.note === 'clock_implausible', JSON.stringify(fromTheFuture.results));
const kept = await prisma.timeClockEvent.findUnique({ where: { id: future.id } });
ok('and kept, so staff can see the clock', kept?.status === 'rejected', kept?.status);

// ─── D11: corrections and roster changes are on record ───────────────────────

const history = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries/${todayIn.id}/history`, { headers: H }).then(unwrap);
const correction = history.changes?.find((c) => c.action === 'time_clock.entry.corrected');
ok("an entry's history lists the correction, with what it replaced",
   correction?.before?.clockOutAt === null && correction?.after?.clockOutAt === fixAt && !!correction?.actorName,
   JSON.stringify(correction));
ok('and the events behind it', history.events?.some((e) => e.id === `admin-close:${todayIn.id}` && e.source === 'admin'));
const chenHistory = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries/${chenIn.id}/history`, { headers: H }).then(unwrap);
ok('a reopened entry keeps the close it set aside in its history',
   chenHistory.events?.some((e) => e.id === auto.id && e.status === 'voided')
     && chenHistory.changes?.some((c) => c.action === 'time_clock.entry.reopened'));

const listed = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?take=50`, { headers: H }).then(unwrap);
const mariaToday = listed.entries?.find((s) => s.id === todayIn.id);
ok('a corrected entry reads as edited', mariaToday?.edited === true);
ok('and no entry carries an NSP ID (D10)', listed.entries?.length > 0 && listed.entries.every((s) => !('nspId' in s)));

await fetch(`${BASE}/orgs/${org.id}/members/${tom.userId}`, {
  method: 'PATCH', headers: H, body: JSON.stringify({ patrolLevel: 'Candidate' }),
});
const rosterAudit = await prisma.auditLog.findFirst({
  where: { orgId: org.id, action: 'member.updated', targetId: tom.userId },
  orderBy: { createdAt: 'desc' },
});
ok('a member edit is audited with before and after',
   rosterAudit?.metadata?.before?.patrolLevel === 'Senior' && rosterAudit?.metadata?.after?.patrolLevel === 'Candidate');

// ─── Corrections that would break the fold are refused ───────────────────────

const overlap = await patchEntry(yesterdayIn.id, { clockOutAt: hoursAgo(3) });
ok("a correction running into the patroller's next entry is refused", overlap.status === 400, String(overlap.status));
const badQuery = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?from=yesterday`, { headers: H });
ok('a list with a date that is not one is a 400, not a 500 (D9)', badQuery.status === 400, String(badQuery.status));
const badStatus = await fetch(`${BASE}/orgs/${org.id}/time-clock/reports/hours?dutyType=napping`, { headers: H });
ok('and so is a report for a duty type that does not exist', badStatus.status === 400, String(badStatus.status));

// ─── D7: the walk ────────────────────────────────────────────────────────────

const walk = (term, params) => fetch(
  `${BASE}/orgs/${org.id}/time-clock/entries?walk=true&${new URLSearchParams(params)}`, { headers: term.H },
).then(unwrap);

const start = await walk(termA, {});
// syncedAt steps back 30s from the walk's start (Plan 60 S1), so it re-sends anything
// written just before. D5 is about what the replay rewrites, so ask from the start itself.
const SYNC_MARGIN_MS = 30_000;
let cursor = new Date(Date.parse(start.syncedAt) + SYNC_MARGIN_MS).toISOString();
// The rest of the cursor's millisecond, so a write in it is not mistaken for this one's.
await new Promise((r) => setTimeout(r, 20));
const janeAgain = clockIn(jane, hoursAgo(1));
await submit(termA, [janeAgain]);
const delta = await walk(termA, { updatedSince: cursor });
const resent = await walk(termA, { updatedSince: start.syncedAt });
ok('a delta from syncedAt re-sends what was written just before the walk (Plan 60 S1)',
   resent.entries?.length > 1 && resent.entries.some((s) => s.id === janeAgain.id), String(resent.entries?.length));
ok("a delta after one clock-in carries that entry alone, not the patroller's history (D5)",
   delta.entries?.length === 1 && delta.entries[0].id === janeAgain.id,
   JSON.stringify(delta.entries?.map((s) => s.id)));

const seen = new Map();
let page = await walk(termA, { take: 2 });
let pages = 1;
for (;;) {
  for (const s of page.entries) seen.set(s.id, (seen.get(s.id) ?? 0) + 1);
  if (!page.nextAfter) break;
  page = await walk(termA, { take: 2, after: page.nextAfter });
  pages++;
}
const live = await prisma.timeEntry.count({ where: { orgId: org.id, deletedAt: null } });
ok('a walk in pages of two returns every entry exactly once',
   pages > 1 && seen.size === live && [...seen.values()].every((n) => n === 1),
   `${pages} pages, ${seen.size} of ${live}`);

const lucy = await patroller('Lucy');
const tie = hoursAgo(2);
const later = clockIn(lucy, tie, { id: `smoke-z-${randomUUID()}` });
await submit(termA, [later]);
cursor = (await walk(termA, {})).syncedAt;
await new Promise((r) => setTimeout(r, 20));
const earlier = clockIn(lucy, tie, { id: `smoke-a-${randomUUID()}` });
await submit(termB, [earlier]);
const tombstones = await walk(termA, { updatedSince: cursor });
const gone = tombstones.entries?.find((s) => s.id === later.id);
ok('an entry the replay no longer produces arrives as a tombstone (D6)',
   !!gone?.deletedAt && tombstones.entries?.some((s) => s.id === earlier.id && !s.deletedAt),
   JSON.stringify(tombstones.entries?.map((s) => [s.id.slice(0, 10), s.deletedAt])));
const screen = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?take=200`, { headers: H }).then(unwrap);
ok('and never reaches a screen', !screen.entries?.some((s) => s.id === later.id));
const legacy = await fetch(`${BASE}/orgs/${org.id}/time-clock/shifts?updatedSince=${encodeURIComponent(cursor)}`, { headers: termA.H }).then(unwrap);
ok('nor an older iPad, which still gets a bare array', Array.isArray(legacy) && !legacy.some((s) => s.id === later.id));

const roster = await fetch(`${BASE}/orgs/${org.id}/time-clock/patrollers?walk=true`, { headers: termA.H }).then(unwrap);
ok("a terminal's roster carries no contact details (D10)",
   roster.patrollers?.length > 0 && roster.patrollers.every((p) => !('email' in p) && !('phone' in p)) && !!roster.syncedAt);
const staffRoster = await fetch(`${BASE}/orgs/${org.id}/time-clock/patrollers`, { headers: H }).then(unwrap);
ok("staff's still does", staffRoster.some((p) => p.email?.startsWith('clock-smoke-')));

// ─── What a terminal may not do ──────────────────────────────────────────────

const refusedTo = async (label, method, path, body) => {
  const r = await fetch(`${BASE}/orgs/${org.id}${path}`, {
    method, headers: termA.H, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  // 403 where a route lets devices in and refuses this one; 401 where it takes people only.
  ok(`a terminal cannot ${label}`, r.status === 403 || r.status === 401, String(r.status));
};
await refusedTo('correct an entry', 'PATCH', `/time-clock/entries/${janeAgain.id}`, { clockOutAt: hoursAgo(0.5) });
await refusedTo('read an entry history', 'GET', `/time-clock/entries/${janeAgain.id}/history`);
await refusedTo('add a member', 'POST', '/members', { firstName: 'X', lastName: 'Y', nspId: 'NOPE1', permissions: [] });
await refusedTo('edit one', 'PATCH', `/members/${tom.userId}`, { patrolLevel: 'Hacked' });
await refusedTo('remove one', 'DELETE', `/members/${tom.userId}`);
// The roster's own writes are gone (Plan 57 D3): people are edited on Members.
for (const [method, path] of [['POST', ''], ['PATCH', `/${tom.id}`], ['DELETE', `/${tom.id}`], ['POST', '/import']]) {
  const r = await fetch(`${BASE}/orgs/${org.id}/time-clock/patrollers${path}`, {
    method, headers: H, ...(method === 'DELETE' ? {} : { body: '{}' }),
  });
  ok(`the old roster route ${method} patrollers${path ? path.replace(tom.id, ':id') : ''} is gone`, r.status === 404, String(r.status));
}
await refusedTo('read the hours report', 'GET', '/time-clock/reports/hours');
await refusedTo('read Health', 'GET', '/time-clock/health');
await refusedTo('read the seasons', 'GET', '/time-clock/seasons');

// ─── D12: seasons ────────────────────────────────────────────────────────────

const setCutover = (seasonCutover) => fetch(`${BASE}/orgs/${org.id}`, {
  method: 'PATCH', headers: { ...H }, body: JSON.stringify({ seasonCutover }),
});
const leap = await setCutover('02-29');
ok('a cutover of February 29 is refused', leap.status === 400, String(leap.status));
const impossible = await setCutover('04-31');
ok('and so is a day that does not exist', impossible.status === 400, String(impossible.status));
const set = await setCutover('07-01');
ok('July 1 is a cutover', set.status === 200, String(set.status));

const seasons = await fetch(`${BASE}/orgs/${org.id}/time-clock/seasons`, { headers: H }).then(unwrap);
const now = new Date();
const startYear = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;
ok('the current season is named by the years it spans',
   seasons.current?.label === `${startYear}–${startYear + 1}` && seasons.current?.startsOn === `${startYear}-07-01`
     && seasons.current?.endsOn === `${startYear + 1}-06-30`,
   JSON.stringify(seasons.current));
const thisSeason = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?take=200&season=${startYear}`, { headers: H }).then(unwrap);
const lastSeason = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?take=200&season=${startYear - 1}`, { headers: H }).then(unwrap);
ok("this season's entries are in this season", thisSeason.entries?.some((s) => s.id === janeAgain.id));
ok("and not in last season's", !lastSeason.entries?.some((s) => s.id === janeAgain.id));
const hoursThisSeason = await fetch(`${BASE}/orgs/${org.id}/time-clock/reports/hours?season=${startYear}`, { headers: H }).then(unwrap);
ok('the hours report takes a season', hoursThisSeason.some?.((r) => r.patrollerId === jane.id));

// Tomorrow as a cutover, kept inside the month so it is a real date in every year.
const tomorrow = now.getDate() < 28
  ? { month: now.getMonth() + 1, day: now.getDate() + 1 }
  : { month: (now.getMonth() + 1) % 12 + 1, day: 1 };
const moved = await setCutover(`${String(tomorrow.month).padStart(2, '0')}-${String(tomorrow.day).padStart(2, '0')}`);
const movedSeasons = await fetch(`${BASE}/orgs/${org.id}/time-clock/seasons`, { headers: H }).then(unwrap);
ok('moving the cutover regroups at once: tomorrow starts the next season, so today is still in the old one',
   // Tomorrow is the cutover, so today is the last day of the season that began a year ago:
   // unless tomorrow is January 1, when today ends the calendar-year season it is named for.
   moved.status === 200 && movedSeasons.current?.startYear === (tomorrow.month === 1 && tomorrow.day === 1 ? now.getFullYear() : now.getFullYear() - 1),
   JSON.stringify(movedSeasons.current));
const cutoverAudit = await prisma.auditLog.findFirst({
  where: { orgId: org.id, action: 'org.season_cutover.changed' }, orderBy: { createdAt: 'desc' },
});
ok('and the change is audited', cutoverAudit?.metadata?.before === '07-01');
await setCutover('07-01');

// ─── Plan 58 D3: the old /shifts routes, for iPads in the field ──────────────

const oldWalk = await fetch(`${BASE}/orgs/${org.id}/time-clock/shifts?walk=true`, { headers: termA.H }).then(unwrap);
ok('/shifts still walks, naming its rows shifts',
   Array.isArray(oldWalk.shifts) && oldWalk.shifts.length > 0 && !('entries' in oldWalk) && !!oldWalk.syncedAt);
const oldHistory = await fetch(`${BASE}/orgs/${org.id}/time-clock/shifts/${janeAgain.id}/history`, { headers: H }).then(unwrap);
ok('and reads a history', Array.isArray(oldHistory.events) && oldHistory.events.some((e) => e.id === janeAgain.id));
const oldPatch = await fetch(`${BASE}/orgs/${org.id}/time-clock/shifts/${janeAgain.id}`, {
  method: 'PATCH', headers: H, body: JSON.stringify({ dutyType: 'training' }),
});
const oldPatchBody = await oldPatch.json();
const oldPatched = oldPatch.ok ? oldPatchBody.data : null;
ok('and corrects one', oldPatch.status === 200 && oldPatched?.dutyType === 'training', `${oldPatch.status} ${JSON.stringify(oldPatchBody).slice(0, 200)}`);
await refusedTo('correct one through /shifts either', 'PATCH', `/time-clock/shifts/${janeAgain.id}`, { dutyType: 'patrol' });
const entryAudit = await prisma.auditLog.findFirst({ where: { orgId: org.id, targetId: janeAgain.id }, orderBy: { createdAt: 'desc' } });
ok('a correction is audited under its new name', entryAudit?.action === 'time_clock.entry.corrected' && entryAudit?.targetType === 'time_entry',
   `${entryAudit?.action} ${entryAudit?.targetType}`);

// ─── D13: Health ─────────────────────────────────────────────────────────────

const health = await fetch(`${BASE}/orgs/${org.id}/time-clock/health`, { headers: H }).then(unwrap);
ok('Health lists the event from a broken clock', health.unapplied?.some((e) => e.id === future.id && e.statusNote === 'clock_implausible'));
ok('and the close a reopen set aside', health.unapplied?.some((e) => e.id === auto.id && e.status === 'voided'));
ok('and the event from a terminal bound elsewhere',
   health.mismatches?.some((e) => e.id === elsewhere.id && e.boundResortName === `${PREFIX} lodge` && e.resortName === `${PREFIX} summit`));
ok('and every terminal', [`${PREFIX} A`, `${PREFIX} B`].every((n) => health.terminals?.some((t) => t.name === n && t.resortName === `${PREFIX} lodge`)));
ok('and a count of entries no device closed', typeof health.stillOpenPastSweep === 'number');

// ─── Cleanup ─────────────────────────────────────────────────────────────────
await prisma.auditLog.deleteMany({
  where: { orgId: org.id, OR: [{ action: { startsWith: 'time_clock.' } }, { action: { startsWith: 'member.' } }] },
});
await cleanup();
await prisma.$disconnect();
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
