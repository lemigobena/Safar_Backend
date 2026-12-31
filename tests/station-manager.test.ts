import './unit/testEnv.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { db } from '../src/config/db.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { uniquePhone } from './integration/helpers/driverTestContext.js';
import {
  cleanupStationTestContext,
  createStationTestContext,
  deleteStationTrips,
  STATION_PASSWORD,
  type StationTestContext,
} from './integration/helpers/stationTestContext.js';

const SM = '/api/station-managers';
let ctx: StationTestContext;
let mgr = '';

const login = (identifier: string, password: string) =>
  ctx.call('POST', '/api/auth/login', undefined, { identifier, password });
const correct = (tripId: string, outcome: string, token = mgr) =>
  ctx.call('POST', `/api/approvals/${tripId}/correct`, token, {
    outcome, reasonCode: 'operator_missed', note: 'Checked the paper slip at the gate.',
  });
const flagged = async (token = mgr, status = 'all') =>
  (await ctx.call('GET', `/api/approvals/flagged?status=${status}`, token)).body.data.items;

before(async () => {
  ctx = await createStationTestContext();
  mgr = ctx.tokens.manager;
});
afterEach(() => deleteStationTrips(ctx));
after(() => cleanupStationTestContext(ctx));

describe('Station Manager API', () => {
  it('signs in, changes the password, and loses access when removed from the station', async () => {
    const first = await login(ctx.managerEmail, STATION_PASSWORD);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.user.role, 'STATION_MANAGER');
    assert.equal(first.body.data.user.stationId, ctx.fx.originStationId);

    const change = (currentPassword: string, newPassword: string) =>
      ctx.call('POST', `${SM}/change-password`, mgr, { currentPassword, newPassword });
    assert.equal((await change('wrong', 'new-pass-1')).status, 401);
    assert.equal((await change(STATION_PASSWORD, 'new-pass-1')).status, 200);
    assert.equal((await login(ctx.managerEmail, STATION_PASSWORD)).status, 401);
    assert.equal((await login(ctx.managerEmail, 'new-pass-1')).status, 200);

    const setActive = (isActive: boolean) =>
      db.orm.public.StationManager.where({ id: ctx.fx.stnMgrId }).update({ isActive, updatedAt: new Date() });
    await setActive(false);
    assert.equal((await ctx.call('GET', `${SM}/overview`, mgr)).status, 401);
    assert.equal((await login(ctx.managerEmail, 'new-pass-1')).status, 403);
    await setActive(true);
  });

  it('manages operators, whose sessions end when they are suspended or removed', async () => {
    const input = { name: 'Selamawit Girma', email: `Selam-${ctx.fx.tag}@safar.test`, phone: uniquePhone('81'), password: 'first-pass' };
    const created = await ctx.call('POST', `${SM}/operators`, mgr, input);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { id } = created.body.data;
    assert.equal(created.body.data.stationName, `Mercato-${ctx.fx.tag}`);
    assert.doesNotMatch(JSON.stringify(created.body), /password/i);
    assert.equal((await ctx.call('POST', `${SM}/operators`, mgr, { ...input, phone: uniquePhone('82') })).body.error!.code, 'EMAIL_EXISTS');
    assert.equal((await ctx.call('POST', `${SM}/operators`, mgr, { ...input, email: `x${input.email}` })).body.error!.code, 'PHONE_EXISTS');

    const session = (await login(input.email, 'first-pass')).body.data.token;
    const dashboard = async () => (await ctx.call('GET', '/api/station-operators/dashboard', session)).status;
    const patch = (body: object) => ctx.call('PATCH', `${SM}/operators/${id}`, mgr, body);
    assert.equal(await dashboard(), 200);

    const suspended = await patch({ isActive: false, suspendedReason: 'Pending shift audit' });
    assert.equal(suspended.body.data.suspendedReason, 'Pending shift audit');
    assert.equal(await dashboard(), 401);
    assert.equal((await login(input.email, 'first-pass')).body.error!.code, 'ACCOUNT_SUSPENDED');
    assert.equal((await ctx.call('GET', `${SM}/operators?status=suspended`, mgr)).body.data.total, 1);
    const active = await patch({ isActive: true, name: 'Selam G.' });
    assert.deepEqual([active.body.data.name, active.body.data.suspendedReason], ['Selam G.', undefined]);
    assert.equal(await dashboard(), 200);

    assert.equal((await ctx.call('POST', `${SM}/operators/${id}/reset-password`, mgr, { newPassword: 'second-pass' })).status, 200);
    assert.equal((await login(input.email, 'second-pass')).status, 200);
    assert.equal((await ctx.call('DELETE', `${SM}/operators/${id}`, mgr)).status, 200);
    assert.equal(await dashboard(), 401);
    assert.equal((await login(input.email, 'second-pass')).status, 401);
    assert.equal((await patch({ name: 'Back again' })).status, 404);

    const logs = (await ctx.call('GET', `${SM}/audit-logs`, mgr)).body.data.items.filter((l: any) => l.entityId === id && l.action.startsWith('OPERATOR_'));
    assert.deepEqual(
      logs.map((l: any) => l.action),
      ['OPERATOR_REMOVED', 'OPERATOR_PASSWORD_RESET', 'OPERATOR_REACTIVATED', 'OPERATOR_SUSPENDED', 'OPERATOR_CREATED'],
    );
    assert.equal((await ctx.call('GET', `${SM}/audit-logs`, ctx.tokens.otherManager)).body.data.total, 0);
  });

  it('records vehicle checks and needs a reason to suspend', async () => {
    const { vehicleId } = ctx.fx;
    const check = (body: object, token = mgr) => ctx.call('PATCH', `/api/vehicles/${vehicleId}/capability`, token, body);
    assert.equal((await ctx.call('GET', '/api/vehicles?status=pending', mgr)).body.data.total, 2);
    assert.equal((await ctx.call('GET', '/api/vehicles', ctx.tokens.otherManager)).body.data.total, 0);
    assert.equal((await check({ capabilityStatus: 'suspended' })).status, 400);
    assert.equal((await check({ capabilityStatus: 'passed' }, ctx.tokens.otherManager)).status, 403);
    assert.equal((await check({ capabilityStatus: 'suspended', notes: 'Worn tyres' })).body.data.notes, 'Worn tyres');
    const passed = (await check({ capabilityStatus: 'passed', notes: 'Tyres replaced' })).body.data;
    assert.deepEqual([passed.capabilityStatus, passed.notes, passed.capacity], ['passed', 'Tyres replaced', 44]);
    const row = await db.orm.public.Vehicle.where({ id: vehicleId }).first();
    assert.deepEqual([row!.capabilityStatus, row!.suspensionReason], ['passed', null]);
  });

  it('reviews a flagged trip once, and keeps escalated trips marked for the region', async () => {
    const [toResolve, toEscalate] = [
      await ctx.addTrip({ status: 'Departed', isFlagged: true }), await ctx.addTrip({ status: 'Departed', isFlagged: true }),
    ];
    const theirs = await ctx.addTrip({ status: 'Departed', isFlagged: true, otherStation: true });
    assert.equal((await flagged(mgr, 'open')).length, 2);
    assert.deepEqual((await flagged(ctx.tokens.otherManager)).map((f: any) => f.tripId), [theirs]);
    assert.equal((await correct(theirs, 'resolved')).status, 403);
    assert.equal((await correct(await ctx.addTrip(), 'resolved')).body.error!.code, 'TRIP_NOT_FLAGGED');

    const both = (await Promise.all([correct(toResolve, 'resolved'), correct(toResolve, 'resolved')])).map((r) => r.status);
    assert.deepEqual(both.sort(), [201, 409]);
    assert.equal((await correct(toEscalate, 'escalated')).body.data.reviewedByName, `Stn-${ctx.fx.tag}`);
    const isFlagged = async (id: string) => (await db.orm.public.Trip.where({ id }).first())!.isFlagged;
    assert.deepEqual([await isFlagged(toResolve), await isFlagged(toEscalate)], [false, true]);

    const [resolved] = await flagged(mgr, 'resolved');
    assert.deepEqual([resolved.tripId, resolved.reasonCode, resolved.reviewedBy], [toResolve, 'operator_missed', `Stn-${ctx.fx.tag}`]);
    const { kpis } = (await ctx.call('GET', `${SM}/overview`, mgr)).body.data;
    assert.deepEqual([kpis.openFlaggedTrips, kpis.resolvedFlaggedTrips, kpis.escalatedFlaggedTrips], [0, 1, 1]);
  });

  it('reports the same totals as the Federal Manager sees for the region', async () => {
    await ctx.addTrip({ status: 'Departed', at: new Date('2021-05-01T21:30:00Z'), paidSeats: 3 });
    const late = await ctx.addTrip({ status: 'Approved', at: new Date('2021-05-02T08:00:00Z'), paidSeats: 2 });
    await ctx.addTrip({ status: 'Announced', at: new Date('2021-05-02T09:00:00Z'), paidSeats: 4 });
    await ctx.addTrip({ status: 'Rejected', at: new Date('2021-05-03T09:00:00Z'), isFlagged: true });
    await db.orm.public.AuditLog.create({
      entityType: 'Trip', entityId: late, action: 'TRIP_DELAY_REPORTED', oldValue: null, newValue: { delayMinutes: 40 },
      actorId: ctx.fx.driverId, actorRole: 'DRIVER', channel: 'Mobile',
    });

    const range = 'from=2021-05-01&to=2021-05-31';
    const { totals, rows } = (await ctx.call('GET', `/api/reports/station?${range}`, mgr)).body.data;
    assert.deepEqual(totals, {
      days: 2, departures: 2, seatsSold: 5, capacity: 88, occupancyRatePct: 6, revenueEtb: 3250, flagged: 1, onTimeRatePct: 50,
    });
    assert.deepEqual(rows.map((r: any) => [r.date, r.departures]), [['2021-05-03', 0], ['2021-05-02', 2]]);

    const federal = signAccessToken({ sub: ctx.fx.fedMgrId, role: 'FEDERAL_MANAGER', name: 'F' });
    const region = (await ctx.call('GET', `/api/federal-managers/reports?${range}&regionId=${ctx.fx.regionId}`, federal)).body.data;
    assert.deepEqual(
      [region.totals.departures, region.totals.seatsSold, region.totals.seatsOffered, region.totals.revenueEtb],
      [totals.departures, totals.seatsSold, totals.capacity, totals.revenueEtb],
    );

    const csv = await fetch(`${ctx.fx.baseUrl}/api/reports/station?${range}&format=csv`, { headers: { authorization: `Bearer ${mgr}` } });
    assert.match(csv.headers.get('content-disposition') ?? '', /\.csv/);
    assert.deepEqual((await csv.text()).split('\n').length, 3);
    for (const bad of ['from=2021-05-31&to=2021-05-01', 'from=2021-02-30']) {
      assert.equal((await ctx.call('GET', `/api/reports/station?${bad}`, mgr)).status, 400);
    }
  });

  it('keeps each station to itself', async () => {
    const { operator, otherManager } = ctx.tokens;
    assert.equal((await ctx.call('GET', `${SM}/overview`, operator)).status, 403);
    assert.equal((await ctx.call('GET', `${SM}/overview?stationId=${ctx.fx.destStationId}`, mgr)).status, 403);
    assert.equal((await ctx.call('PATCH', `${SM}/operators/${ctx.otherOperatorId}`, mgr, { isActive: false })).status, 403);
    assert.equal((await ctx.call('GET', `${SM}/operators`, otherManager)).body.data.total, 1);
  });

  it('still edits fares, which are kept in memory for now', async () => {
    const created = await ctx.call('POST', `${SM}/tariffs`, mgr, { destination: 'Jimma', stops: 2, officialFareEtb: 500 });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const patch = (token: string) => ctx.call('PATCH', `${SM}/tariffs/${created.body.data.id}`, token, { officialFareEtb: 520 });
    assert.equal((await patch(mgr)).body.data.officialFareEtb, 520);
    assert.equal((await patch(ctx.tokens.otherManager)).status, 403);
    assert.equal((await ctx.call('GET', `${SM}/tariffs`, mgr)).body.data.total, 1);
  });
});
