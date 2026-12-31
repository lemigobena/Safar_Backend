import '../unit/testEnv.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { db } from '../../src/config/db.js';
import { ALL_SAFAR_ROLES } from '../../src/middlewares/rbac.middleware.js';
import { signAccessToken, type UserRole } from '../../src/utils/jwt.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  uniquePhone,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

const PASSWORD = '123456';
const API = '/api/federal-managers';
// Long before other tests' dates, so only this file's trips are in the report.
const DAY_ONE = '2021-03-10';
const DAY_TWO = '2021-03-11';

let fx: DriverTestFixtures;
let token = '';
let farRegionId = '';
let farStationId = '';
let farRouteId = '';
const managerIds: string[] = [];

const call = (method: string, path: string, body?: unknown, as = token) =>
  apiRequest<any>(fx.baseUrl, method, path, { token: as, ...(body === undefined ? {} : { body }) });
const report = (query: string) => call('GET', `${API}/reports?${query}`);
const newManager = (overrides: Record<string, unknown> = {}) => ({
  name: 'Second Manager',
  phone: uniquePhone('55'),
  email: `second-${Math.random().toString(36).slice(2)}@safar.test`,
  regionId: fx.regionId,
  preferredLang: 'AO',
  ...overrides,
});

async function addTrip(opts: {
  at: string;
  status: 'Announced' | 'Approved' | 'Departed' | 'Arrived' | 'Cancelled';
  /** Minutes after the planned time. */
  leftAfter?: number;
  routeId: string;
  stationId?: string;
  payments: { amount: string; status: 'Paid' | 'RefundPending' | 'Refunded' | 'Pending' }[];
}) {
  const now = new Date();
  const trip = await db.orm.public.Trip.create({
    routeId: opts.routeId,
    stationId: opts.stationId ?? fx.originStationId,
    driverId: fx.driverId,
    vehicleId: fx.vehicleId,
    plannedDeparture: new Date(opts.at),
    actualDeparture: opts.leftAfter ? new Date(Date.parse(opts.at) + opts.leftAfter * 60_000) : null,
    status: opts.status,
    updatedAt: now,
  });
  for (const [i, payment] of opts.payments.entries()) {
    const reservation = await db.orm.public.Reservation.create({
      tripId: trip.id,
      walkInName: `SecretPax-${fx.tag}`,
      seatNo: i + 1,
      bookingCode: `FM-${fx.tag}-${trip.id.slice(0, 8)}-${i}`,
      channel: 'WalkIn',
      status: payment.status === 'Paid' ? 'Confirmed' : payment.status === 'Pending' ? 'Locked' : 'Cancelled',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: reservation.id,
      amount: payment.amount,
      method: 'OperatorCash',
      status: payment.status,
      updatedAt: now,
    });
  }
  return trip.id;
}

describe('Federal Manager API', () => {
  before(async () => {
    fx = await createDriverTestFixtures();
    const now = new Date();
    // Accounts are registered with a lower-case email; the shared fixture is not.
    await db.orm.public.FederalManager.where({ id: fx.fedMgrId }).update({ email: `fed-${fx.tag}@safar.test`.toLowerCase(), updatedAt: now });
    const region = await db.orm.public.Region.create({ name: `FarRegion-${fx.tag}`, code: `FR-${fx.tag}`, updatedAt: now });
    farRegionId = region.id;
    const station = await db.orm.public.Station.create({
      name: `SecretStation-${fx.tag}`, city: `Far-${fx.tag}`, regionId: region.id, isActive: true, updatedAt: now,
    });
    farStationId = station.id;
    const route = await db.orm.public.Route.create({
      originStationId: fx.originStationId, destinationStationId: station.id, officialFare: '100.00', isActive: true, updatedAt: now,
    });
    farRouteId = route.id;

    // 00:30 on 10 March in Ethiopia is still 9 March in UTC.
    const delayedTripId = await addTrip({ at: '2021-03-09T21:30:00Z', status: 'Departed', routeId: farRouteId, payments: [
      { amount: '100.10', status: 'Paid' }, { amount: '100.20', status: 'Paid' }, { amount: '100.00', status: 'Pending' }, { amount: '100.00', status: 'Refunded' },
    ] });
    await addTrip({ at: '2021-03-10T06:00:00Z', status: 'Arrived', leftAfter: 16, routeId: fx.outboundRouteId, payments: [{ amount: '650.00', status: 'Paid' }] });
    // The same route driven back from the far region.
    await addTrip({ at: '2021-03-11T06:00:00Z', status: 'Approved', leftAfter: 15, routeId: farRouteId, stationId: farStationId, payments: [{ amount: '100.00', status: 'Paid' }] });
    await addTrip({ at: '2021-03-11T07:00:00Z', status: 'Cancelled', routeId: fx.outboundRouteId, payments: [{ amount: '650.00', status: 'RefundPending' }] });
    await addTrip({ at: '2021-03-11T08:00:00Z', status: 'Announced', routeId: fx.outboundRouteId, payments: [{ amount: '650.00', status: 'Paid' }] });
    await db.orm.public.AuditLog.create({
      entityType: 'Trip', entityId: delayedTripId, action: 'TRIP_DELAY_REPORTED', oldValue: null, newValue: { delayMinutes: 30 },
      actorId: fx.driverId, actorRole: 'DRIVER', channel: 'Mobile',
    });
    for (const [requestedDate, seatsRequested] of [['2021-03-09T21:30:00Z', 4], ['2021-03-11T20:59:00Z', 3], ['2021-03-11T21:00:00Z', 9]] as const) {
      await db.orm.public.TripRequest.create({
        passengerId: fx.passengerId, routeId: farRouteId, requestedDate: new Date(requestedDate), seatsRequested, channel: 'Mobile',
      });
    }
    // Midnight on 12 March in Ethiopia is outside the report.
    await addTrip({ at: '2021-03-11T21:00:00Z', status: 'Departed', routeId: fx.outboundRouteId, payments: [{ amount: '650.00', status: 'Paid' }] });
  });

  after(async () => {
    await db.orm.public.TripRequest.where({ routeId: farRouteId }).deleteAll();
    await db.orm.public.AuditLog.where({ actorId: fx.driverId }).deleteAll();
    for (const id of managerIds) {
      await db.orm.public.AuditLog.where({ entityId: id }).deleteAll();
      await db.orm.public.RegionalManager.where({ id }).delete();
    }
    await db.orm.public.AuditLog.where({ actorId: fx.fedMgrId }).deleteAll();
    await db.orm.public.AuditLog.where({ actorId: fx.regMgrId }).deleteAll();
    for (const trip of await db.orm.public.Trip.where({ routeId: farRouteId }).all()) {
      for (const r of await db.orm.public.Reservation.where({ tripId: trip.id }).all()) {
        await db.orm.public.Payment.where({ reservationId: r.id }).deleteAll();
        await db.orm.public.Reservation.where({ id: r.id }).delete();
      }
      await db.orm.public.Trip.where({ id: trip.id }).delete();
    }
    await db.orm.public.Route.where({ id: farRouteId }).delete();
    await db.orm.public.Station.where({ id: farStationId }).delete();
    await db.orm.public.Region.where({ id: farRegionId }).delete();
    await cleanupDriverTestFixtures(fx);
    await closeTestServer(fx.server);
  });

  it('signs in by email and never returns the password hash', async () => {
    const res = await call('POST', '/api/auth/federal/login', { email: `FED-${fx.tag}@safar.test`, password: PASSWORD }, '');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.role, 'FEDERAL_MANAGER');
    assert.doesNotMatch(JSON.stringify(res.body), /passwordHash/);
    token = res.body.data.token;
    const me = await call('GET', '/api/auth/me');
    assert.equal(me.body.data.user.id, fx.fedMgrId);
  });

  it('refuses every other role, and requests with no token', async () => {
    const subjects: Partial<Record<UserRole, string>> = {
      DRIVER: fx.driverId, PASSENGER: fx.passengerId, REGIONAL_MANAGER: fx.regMgrId,
      STATION_MANAGER: fx.stnMgrId, STATION_OPERATOR: fx.operatorId, DEVELOPER: fx.devId,
    };
    const routes: [string, string][] = [
      ['GET', '/overview'], ['GET', `/reports?from=${DAY_ONE}&to=${DAY_ONE}`], ['GET', '/regional-managers'],
      ['POST', '/regional-managers'], ['POST', `/regional-managers/${fx.regMgrId}/suspend`], ['POST', `/regional-managers/${fx.regMgrId}/activate`],
    ];
    for (const [method, path] of routes) {
      for (const role of ALL_SAFAR_ROLES.filter((r) => r !== 'FEDERAL_MANAGER')) {
        const other = signAccessToken({ sub: subjects[role]!, role, name: role });
        const res = await call(method, API + path, method === 'POST' ? {} : undefined, other);
        assert.equal(res.status, 403, `${role} ${method} ${path}`);
      }
      assert.equal((await call(method, API + path, method === 'POST' ? {} : undefined, '')).status, 401);
    }
  });

  it('registers several Regional Managers in one region, each able to sign in', async () => {
    const input = newManager();
    const res = await call('POST', `${API}/regional-managers`, input);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { manager, temporaryPassword } = res.body.data;
    managerIds.push(manager.id);
    assert.equal(manager.regionId, fx.regionId);

    const list = await call('GET', `${API}/regional-managers`);
    const inRegion = list.body.data.managers.filter((m: { regionId: string }) => m.regionId === fx.regionId);
    assert.equal(inRegion.filter((m: { isActive: boolean }) => m.isActive).length, 2);
    assert.doesNotMatch(JSON.stringify(list.body), /passwordHash/);

    const login = await call('POST', '/api/auth/regional/login', { identifier: input.email, password: temporaryPassword }, '');
    assert.equal(login.status, 200, JSON.stringify(login.body));

    const audit = await db.orm.public.AuditLog.where({ entityId: manager.id, action: 'REGIONAL_MANAGER_REGISTERED' }).first();
    assert.equal(audit?.actorId, fx.fedMgrId);
    assert.ok(!JSON.stringify(audit?.newValue).includes(temporaryPassword));
  });

  it('refuses duplicate contacts, unknown regions and bad input', async () => {
    const existing = (await db.orm.public.RegionalManager.where({ id: fx.regMgrId }).first())!;
    const email = `REUSED-${fx.tag}@safar.test`;
    await db.orm.public.RegionalManager.where({ id: fx.regMgrId }).update({ email: email.toLowerCase(), updatedAt: new Date() });
    const dup = await call('POST', `${API}/regional-managers`, newManager({ phone: existing.phone, email }));
    assert.equal(dup.status, 409);
    assert.deepEqual((dup.body.error!.details as { fields: string[] }).fields, ['phone', 'email']);

    assert.equal((await call('POST', `${API}/regional-managers`, newManager({ regionId: 'missing' }))).status, 404);
    for (const bad of [{ phone: '12345' }, { email: 'nope' }, { name: ' ' }, { regionId: '' }, { isActive: false }]) {
      assert.equal((await call('POST', `${API}/regional-managers`, newManager(bad))).status, 400, JSON.stringify(bad));
    }
  });

  it('suspends one manager at once without touching the other, then activates them again', async () => {
    const managerId = managerIds[0]!;
    const theirs = signAccessToken({ sub: managerId, role: 'REGIONAL_MANAGER', name: 'x' });
    const other = signAccessToken({ sub: fx.regMgrId, role: 'REGIONAL_MANAGER', name: 'y' });
    const stations = (as: string) => call('GET', '/api/regional-managers/stations', undefined, as);
    assert.equal((await stations(theirs)).status, 200);

    assert.equal((await call('POST', `${API}/regional-managers/${managerId}/suspend`, { reason: '  ' })).status, 400);
    const res = await call('POST', `${API}/regional-managers/${managerId}/suspend`, { reason: 'Transferred' });
    assert.equal(res.body.data.isActive, false);
    assert.equal((await stations(theirs)).status, 401, 'an existing session stops working');
    assert.equal((await stations(other)).status, 200, 'the other manager is not affected');
    assert.equal((await call('POST', `${API}/regional-managers/${managerId}/suspend`, { reason: 'Again' })).status, 409);

    const audit = await db.orm.public.AuditLog.where({ entityId: managerId, action: 'REGIONAL_MANAGER_SUSPENDED' }).first();
    assert.equal((audit?.newValue as { reason: string }).reason, 'Transferred');

    assert.equal((await call('POST', `${API}/regional-managers/${managerId}/activate`)).body.data.isActive, true);
    assert.equal((await stations(theirs)).status, 200);
    assert.equal((await call('POST', `${API}/regional-managers/${managerId}/activate`)).status, 409);
    assert.equal((await call('POST', `${API}/regional-managers/missing/activate`)).status, 404);
  });

  it('counts departures, on-time trips and cancellations by region, day and region pair', async () => {
    const res = await report(`from=${DAY_ONE}&to=${DAY_TWO}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { totals, days, regions, corridors } = res.body.data;
    assert.deepEqual(totals, { departures: 3, interRegional: 2, onTime: 1, cancelled: 1 });
    assert.deepEqual(days.map((d: any) => [d.date, d.departures, d.onTime, d.cancelled]), [[DAY_ONE, 2, 0, 0], [DAY_TWO, 1, 1, 1]]);
    const own = regions.find((r: any) => r.regionId === fx.regionId);
    const far = regions.find((r: any) => r.regionId === farRegionId);
    assert.deepEqual([own.departures, own.interRegional, own.onTime, own.cancelled], [2, 1, 0, 1]);
    assert.deepEqual([far.departures, far.interRegional, far.onTime, far.cancelled], [1, 1, 1, 0]);
    assert.deepEqual(
      corridors.map((c: any) => [c.from, c.to, c.departures, c.onTime]).sort(),
      [[`FarRegion-${fx.tag}`, `TestRegion-${fx.tag}`, 1, 1], [`TestRegion-${fx.tag}`, `FarRegion-${fx.tag}`, 1, 0]],
    );
  });

  it('compares with the same number of days just before', async () => {
    const { totals, previous } = (await report(`from=${DAY_TWO}&to=${DAY_TWO}`)).body.data;
    assert.deepEqual([totals.departures, previous.departures, previous.cancelled], [1, 2, 0]);
    const next = (await report('from=2021-03-12&to=2021-03-13')).body.data;
    assert.deepEqual(next.previous, { departures: 3, interRegional: 2, onTime: 1, cancelled: 1 });
  });

  it('shows where passengers asked to travel, next to the trips that ran', async () => {
    const { demand } = (await report(`from=${DAY_ONE}&to=${DAY_TWO}`)).body.data;
    assert.deepEqual(demand, [
      { from: `TestRegion-${fx.tag}`, to: `FarRegion-${fx.tag}`, requests: 2, seatsRequested: 7, departures: 1 },
    ]);
    assert.deepEqual((await report(`from=${DAY_ONE}&to=${DAY_TWO}&regionId=${farRegionId}`)).body.data.demand, []);
  });

  it('counts vehicle checks, expired licences and stations with no manager', async () => {
    const { safety, coverage } = (await report(`from=${DAY_ONE}&to=${DAY_ONE}`)).body.data;
    const own = (rows: any[]) => rows.find((r) => r.region === `TestRegion-${fx.tag}`);
    const far = (rows: any[]) => rows.find((r) => r.region === `FarRegion-${fx.tag}`);
    const { region: _, ...figures } = own(safety);
    assert.deepEqual(figures, { vehicles: 2, passed: 0, pending: 2, suspended: 0, drivers: 2, expiredLicences: 1 });
    assert.equal(far(safety).vehicles, 0);
    const stations = await db.orm.public.Station.where({ regionId: fx.regionId, isActive: true }).all();
    assert.deepEqual([own(coverage).activeManagers, own(coverage).stations], [2, stations.length]);
    assert.equal(own(coverage).stationsWithoutManager, stations.length - 1);
    assert.deepEqual([far(coverage).activeManagers, far(coverage).stations, far(coverage).stationsWithoutManager], [0, 1, 1]);
  });

  it('does not count an approved trip before its planned time', async () => {
    const at = new Date(Date.now() + 10 * 86_400_000);
    const day = new Date(at.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
    await addTrip({ at: at.toISOString(), status: 'Approved', routeId: farRouteId, payments: [{ amount: '100.00', status: 'Paid' }] });
    const { totals } = (await report(`from=${day}&to=${day}&regionId=${fx.regionId}`)).body.data;
    assert.equal(totals.departures, 0);
  });

  it('limits a report to one region', async () => {
    const { totals, regions, managers } = (await report(`from=${DAY_ONE}&to=${DAY_TWO}&regionId=${farRegionId}`)).body.data;
    assert.equal(totals.departures, 1);
    assert.equal(regions.length, 1);
    assert.equal(managers.length, 0);
    assert.equal((await report(`from=${DAY_ONE}&to=${DAY_TWO}&regionId=missing`)).status, 404);
  });

  it('never reveals a station, vehicle, driver, passenger, seat sales or money', async () => {
    const responses = [await report(`from=${DAY_ONE}&to=${DAY_TWO}`), await call('GET', `${API}/overview`)];
    for (const res of responses) assert.equal(res.status, 200);
    const text = JSON.stringify(responses.map((res) => res.body));
    for (const secret of [`Mercato-${fx.tag}`, `SecretStation-${fx.tag}`, `ET-${fx.tag}`, `Fita-${fx.tag}`, `SecretPax-${fx.tag}`, fx.originStationId, fx.driverId, fx.vehicleId, 'flagged', 'seatsSold', 'revenue', 'refund']) {
      assert.ok(!text.includes(secret), secret);
    }
  });

  it('refuses impossible, reversed and too long periods', async () => {
    for (const query of ['', 'from=2021-02-30&to=2021-03-01', 'from=2021-03-02&to=2021-03-01', 'from=2020-01-01&to=2021-03-01', "from=2021-01-01'--&to=2021-03-01"]) {
      assert.equal((await report(query)).status, 400, query);
    }
  });

  it('shows what Regional Managers did, without failed sign-ins', async () => {
    const actor = { actorId: fx.regMgrId, actorRole: 'REGIONAL_MANAGER', entityType: 'StationManager', entityId: 'x', channel: 'Web' };
    await db.orm.public.AuditLog.create({ ...actor, action: 'SUBORDINATE_CREATED', oldValue: null, newValue: null });
    await db.orm.public.AuditLog.create({ ...actor, action: 'REGIONAL_MANAGER_LOGIN_FAILED', oldValue: null, newValue: null });
    const saved = await db.orm.public.AuditLog.where({ actorId: fx.regMgrId, action: 'SUBORDINATE_CREATED' }).first();
    const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
    const { managers } = (await report(`from=${today}&to=${today}&regionId=${fx.regionId}`)).body.data;
    const mine = managers.find((m: any) => m.id === fx.regMgrId);
    assert.deepEqual([mine.assigned, mine.removed, mine.lastActionAt], [1, 0, saved!.createdAt.toISOString()]);
  });

  it('gives an overview for today', async () => {
    const { data } = (await call('GET', `${API}/overview`)).body;
    assert.ok(data.regions.some((r: any) => r.regionId === fx.regionId && r.activeManagers === 2 && r.cancelled === 0));
    assert.ok(data.activeManagers >= 2);
    assert.ok(data.corridors.length <= 5);
  });

  it('locks the account after five wrong passwords, and stops a disabled account', async () => {
    const login = (password: string) => call('POST', '/api/auth/federal/login', { email: `fed-${fx.tag}@safar.test`, password }, '');
    for (let i = 0; i < 4; i++) assert.equal((await login('wrong')).status, 401);
    const locked = await login('wrong');
    assert.equal(locked.status, 403);
    assert.equal(locked.body.error!.code, 'ACCOUNT_LOCKED');
    assert.equal((await login(PASSWORD)).status, 403, 'the right password does not unlock it early');

    await db.orm.public.FederalManager.where({ id: fx.fedMgrId }).update({ isActive: false, updatedAt: new Date() });
    assert.equal((await call('GET', `${API}/overview`)).status, 401);
  });
});
