// Time entries tagged with a special event (Plan 62), against a running API and a real
// database: iPads create and set an event beside their resort, clock-ins carry it to their
// entries, the phone and staff tag too, the filters find it, and retiring clears the iPads.
//
//   PORT=4001 node apps/api/dist/src/main.js &
//   node apps/api/scripts/smoke-time-clock-special-events.mjs
//
// Signs in two people: leave a minute after another smoke. Everything lives in the smoke
// org and is removed on the way out.

import { PrismaClient } from '@prisma/client';
import { createId } from '@paralleldrive/cuid2';
import { randomUUID } from 'crypto';

import { smokeOrg, smokeStaff, smokeSession } from './_fixture.mjs';

const prisma = new PrismaClient();
const BASE = process.env.SMOKE_BASE ?? 'http://localhost:4001/api/v1';
const body = async (r) => { const b = await r.json(); return b && b.success && 'data' in b ? b.data : b; };
let failures = 0;
const ok = (label, cond, extra = '') => {
  if (!cond) failures++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? ' — ' + extra : ''}`);
};

const PREFIX = 'Special event smoke';
const MAIL = (n) => `special-event-smoke-${n}@patrolkit.invalid`;
const org = await smokeOrg(prisma);

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { startsWith: 'special-event-smoke-' } }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  const profiles = await prisma.patrollerProfile.findMany({ where: { membership: { userId: { in: userIds } } }, select: { id: true } });
  const ids = profiles.map((p) => p.id);
  await prisma.timeClockEvent.deleteMany({ where: { patrollerId: { in: ids } } });
  await prisma.timeEntry.deleteMany({ where: { patrollerId: { in: ids } } });
  await prisma.patrollerProfile.deleteMany({ where: { id: { in: ids } } });
  await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.contactChallenge.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.membership.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.device.deleteMany({ where: { orgId: org.id, name: { startsWith: PREFIX } } });
  await prisma.resort.deleteMany({ where: { orgId: org.id, name: { startsWith: PREFIX } } });
  const events = await prisma.specialEvent.findMany({ where: { orgId: org.id, name: { startsWith: PREFIX } }, select: { id: true } });
  await prisma.auditLog.deleteMany({ where: { orgId: org.id, targetType: 'special_event', targetId: { in: events.map((e) => e.id) } } });
  await prisma.specialEvent.deleteMany({ where: { id: { in: events.map((e) => e.id) } } });
}
await cleanup();

await prisma.orgModule.upsert({
  where: { orgId_moduleKey: { orgId: org.id, moduleKey: 'time_tracking' } },
  update: { enabled: true },
  create: { id: createId(), orgId: org.id, moduleKey: 'time_tracking', enabled: true, enabledAt: new Date() },
});
const resort = (name) => prisma.resort.create({
  data: { id: createId(), orgId: org.id, name: `${PREFIX} ${name}`, timeZone: 'America/New_York', updatedAt: new Date() },
});
const lodge = await resort('lodge');
const summit = await resort('summit');

// The sweep time 12 hours from now, so the last 12 hours' clock-ins stay open.
const sweepTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  .format(new Date(Date.now() + 12 * 3600_000));
await prisma.timeClockSettings.upsert({
  where: { orgId: org.id },
  update: { autoCloseLocalTime: sweepTime, autoCloseAfterHours: 4 },
  create: { id: createId(), orgId: org.id, autoCloseLocalTime: sweepTime, autoCloseAfterHours: 4 },
});

const { user: staff } = await smokeStaff(prisma, org, [
  'time_tracking:report', 'time_tracking:manage', 'time_tracking:admin', 'org:manage', 'org:read',
  'users:read', 'users:invite', 'users:manage',
]);
const H = { authorization: `Bearer ${await smokeSession(prisma, BASE, staff, body)}`, 'content-type': 'application/json' };
const staffCall = (method, path, payload) => fetch(`${BASE}/orgs/${org.id}${path}`, {
  method, headers: H, ...(payload ? { body: JSON.stringify(payload) } : {}),
});

async function tablet(name, resortId) {
  const made = await staffCall('POST', '/devices', { name: `${PREFIX} ${name}`, role: 'org.tablet' }).then(body);
  const tok = await fetch(`${BASE}/auth/device/token`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId: made.clientId, clientSecret: made.clientSecret }),
  }).then(body);
  const T = { authorization: `Bearer ${tok.accessToken}`, 'content-type': 'application/json' };
  await fetch(`${BASE}/devices/me/resort`, { method: 'PATCH', headers: T, body: JSON.stringify({ resortId }) });
  const call = (method, path, payload) => fetch(`${BASE}${path}`, { method, headers: T, ...(payload ? { body: JSON.stringify(payload) } : {}) });
  return { id: made.id, H: T, call };
}
const lodgeIpad = await tablet('lodge iPad', lodge.id);
const summitIpad = await tablet('summit iPad', summit.id);

let n = 0;
async function patroller(first, { session = false } = {}) {
  n++;
  const m = await staffCall('POST', '/members', {
    firstName: first, lastName: 'Smoke', nspId: `SPEVT${n}${Date.now() % 100000}`, email: MAIL(`${first.toLowerCase()}-${n}`),
    patrolLevel: 'Basic', permissions: [],
  }).then(body);
  if (!m.membershipId) throw new Error(`could not add member: ${JSON.stringify(m)}`);
  const profile = await prisma.patrollerProfile.findUniqueOrThrow({ where: { membershipId: m.membershipId } });
  const p = { id: profile.id };
  if (session) {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: m.userId } });
    const P = { authorization: `Bearer ${await smokeSession(prisma, BASE, user, body)}`, 'content-type': 'application/json' };
    p.call = (method, path, payload) => fetch(`${BASE}/me/orgs/${org.id}/time-clock${path}`, {
      method, headers: P, ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  }
  return p;
}

const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const clockIn = (p, resortId, at, o = {}) => ({ id: randomUUID(), resortId, patrollerId: p.id, type: 'clock_in', dutyType: 'patrol', occurredAt: at, ...o });
const send = (ipad, events) => fetch(`${BASE}/orgs/${org.id}/time-clock/events`, {
  method: 'POST', headers: ipad.H, body: JSON.stringify({ events }),
}).then(body);
const entryOf = (p) => prisma.timeEntry.findFirst({ where: { patrollerId: p.id, deletedAt: null }, orderBy: { clockInAt: 'desc' } });

// ─── An iPad creates an event and sets it, beside its resort (U3, R4, R6) ──────

const EVENTS = `/orgs/${org.id}/time-clock/special-events`;
const made = await lodgeIpad.call('POST', EVENTS, { name: `${PREFIX} Spring Race` });
const race = await body(made);
ok('an iPad creates an event', (made.status === 201 || made.status === 200) && !!race.id, `${made.status} ${JSON.stringify(race).slice(0, 120)}`);
const again = await summitIpad.call('POST', EVENTS, { name: `  ${PREFIX.toUpperCase()} spring race ` }).then(body);
ok('another iPad creating the same name gets the same event (R4)', again.id === race.id, `${again.id} ${race.id}`);

const set = await lodgeIpad.call('PATCH', '/devices/me/special-event', { specialEventId: race.id }).then(body);
ok('the iPad sets it, and keeps its resort (R6)', set.specialEvent?.id === race.id && set.resort?.id === lodge.id,
   `${set.specialEvent?.name} at ${set.resort?.name}`);
await summitIpad.call('PATCH', '/devices/me/special-event', { specialEventId: race.id });

// ─── Clock-ins carry the tag to their entries (R2) ───────────────────────────

const ann = await patroller('Ann');
const annIn = clockIn(ann, lodge.id, hoursAgo(2), { specialEventId: race.id });
const annSent = await send(lodgeIpad, [annIn]);
const annEntry = await entryOf(ann);
ok('a tagged clock-in gives a tagged entry at its resort', annSent.results?.[0]?.status === 'applied'
   && annEntry?.specialEventId === race.id && annEntry?.resortId === lodge.id, `${annSent.results?.[0]?.status} ${annEntry?.specialEventId}`);

const walk = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?walk=true`, { headers: lodgeIpad.H }).then(body);
const walked = walk.entries?.find((e) => e.id === annIn.id);
ok('the walk carries the event and its name', walked?.specialEventId === race.id && walked?.specialEventName === `${PREFIX} Spring Race`,
   JSON.stringify(walked?.specialEventName));

const ben = await patroller('Ben');
const benSent = await send(summitIpad, [clockIn(ben, summit.id, hoursAgo(2), { specialEventId: race.id })]);
const benEntry = await entryOf(ben);
ok('an iPad at another resort tags the same event (R1)', benSent.results?.[0]?.status === 'applied'
   && benEntry?.specialEventId === race.id && benEntry?.resortId === summit.id);

const cy = await patroller('Cy');
const unknown = await send(lodgeIpad, [clockIn(cy, lodge.id, hoursAgo(1), { specialEventId: 'no-such-event' })]);
ok('a clock-in naming an unknown event is rejected', unknown.results?.[0]?.status === 'rejected'
   && unknown.results?.[0]?.note === 'unknown_special_event', JSON.stringify(unknown.results));

// ─── The phone (U4) ──────────────────────────────────────────────────────────

const dee = await patroller('Dee', { session: true });
const listed = await dee.call('GET', '/special-events').then(body);
ok("the phone lists current events", Array.isArray(listed) && listed.some((e) => e.id === race.id), JSON.stringify(listed).slice(0, 120));
const phoneIn = await dee.call('POST', '/events', { id: randomUUID(), type: 'clock_in', resortId: summit.id, dutyType: 'patrol', specialEventId: race.id }).then(body);
ok('a phone clock-in can carry the event', phoneIn.entry?.specialEventId === race.id && phoneIn.entry?.resortId === summit.id,
   JSON.stringify(phoneIn.entry?.specialEventName));

// ─── Staff: tag, clear, and the filters (R2, §3.5) ───────────────────────────

const eve = await patroller('Eve');
const added = await staffCall('POST', `/time-clock/patrollers/${eve.id}/shifts`, {
  resortId: lodge.id, dutyType: 'patrol', specialEventId: race.id, clockInAt: hoursAgo(30), clockOutAt: hoursAgo(26),
}).then(body);
ok('staff add a tagged entry', added.specialEventId === race.id, JSON.stringify(added).slice(0, 160));
const cleared = await staffCall('PATCH', `/time-clock/entries/${annIn.id}`, { specialEventId: null }).then(body);
ok("staff clear an entry's tag", cleared.specialEventId === null, JSON.stringify(cleared.specialEventId));
const retag = await staffCall('PATCH', `/time-clock/entries/${annIn.id}`, { specialEventId: race.id }).then(body);
ok('and set it again', retag.specialEventId === race.id);

const filtered = await staffCall('GET', `/time-clock/entries?specialEventId=${race.id}&take=100`).then(body);
ok('the entries filter finds every tagged entry, across resorts', filtered.total === 4,
   `${filtered.total}: ${filtered.entries?.map((e) => e.resortName).join(', ')}`);
const hours = await staffCall('GET', `/time-clock/reports/hours?specialEventId=${race.id}`).then(body);
ok('the Hours report filters by it', Array.isArray(hours) && hours.length === 1 && hours[0].patrollerId === eve.id,
   JSON.stringify(hours).slice(0, 160));

// ─── Rename and retire (R4, R5) ──────────────────────────────────────────────

const other = await staffCall('POST', '/time-clock/special-events', { name: `${PREFIX} Fundraiser` }).then(body);
const clash = await staffCall('PATCH', `/time-clock/special-events/${other.id}`, { name: `${PREFIX} spring race` });
ok('renaming onto a current name is refused (R4)', clash.status === 409 && (await body(clash)).code === 'name_taken', String(clash.status));
const before = (await entryOf(ann)).updatedAt;
const renamed = await staffCall('PATCH', `/time-clock/special-events/${race.id}`, { name: `${PREFIX} Spring Race 2026` }).then(body);
const after = await entryOf(ann);
const rewalk = await fetch(`${BASE}/orgs/${org.id}/time-clock/entries?walk=true&updatedSince=${before.toISOString()}`, { headers: lodgeIpad.H }).then(body);
ok('renaming re-sends its entries with the new name', renamed.name === `${PREFIX} Spring Race 2026` && after.updatedAt > before
   && rewalk.entries?.find((e) => e.id === annIn.id)?.specialEventName === `${PREFIX} Spring Race 2026`, `${before.toISOString()} → ${after.updatedAt.toISOString()}`);
const retired = await staffCall('PATCH', `/time-clock/special-events/${race.id}`, { retired: true }).then(body);
ok('staff retire it, and it counts its entries', !!retired.retiredAt && retired.entryCount === 4, `${retired.retiredAt} ${retired.entryCount}`);

const me = await lodgeIpad.call('GET', '/devices/me').then(body);
ok('the iPads stop tagging and keep their resort (R5)', me.specialEvent === null && me.resort?.id === lodge.id,
   `${JSON.stringify(me.specialEvent)} ${me.resort?.name}`);
const late = await patroller('Fay');
const lateSent = await send(lodgeIpad, [clockIn(late, lodge.id, hoursAgo(1), { specialEventId: race.id })]);
ok('a clock-in tagged before the iPad heard is still accepted (R5)', lateSent.results?.[0]?.status === 'applied'
   && (await entryOf(late))?.specialEventId === race.id, JSON.stringify(lateSent.results));
const reset = await lodgeIpad.call('PATCH', '/devices/me/special-event', { specialEventId: race.id });
ok('an iPad cannot set a retired event', reset.status === 400, String(reset.status));
const current = await staffCall('GET', '/time-clock/special-events').then(body);
ok('a retired event leaves the list', !current.some((e) => e.id === race.id) && current.some((e) => e.id === other.id));
const restored = await staffCall('PATCH', `/time-clock/special-events/${race.id}`, { retired: false }).then(body);
ok('and can be restored', restored.retiredAt === null);

await cleanup();
await prisma.$disconnect();
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exitCode = failures ? 1 : 0;
