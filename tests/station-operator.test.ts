import './unit/testEnv.js';
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { clearRecentSimulatedSms, getRecentSimulatedSms } from '../src/adapters/sms.js';
import { db } from '../src/config/db.js';
import { expireStaleSeatLocks } from '../src/jobs/seatLock.job.js';
import { uniquePhone } from './integration/helpers/driverTestContext.js';
import {
  cleanupStationTestContext,
  createStationTestContext,
  deleteStationTrips,
  STATION_PASSWORD,
  type StationTestContext,
} from './integration/helpers/stationTestContext.js';

const DAY_MS = 86_400_000;
let ctx: StationTestContext;
let op = '';

const hold = (tripId: string, seats: string[], token = op) =>
  ctx.call('POST', '/api/reservations', token, { tripId, seats, walkInName: 'Mekdes Alemu', walkInPhone: '+251911842310' });
const checkout = (reservationIds: string[], token = op) =>
  ctx.call('POST', '/api/reservations/checkout', token, { reservationIds });
const approve = (tripId: string, token = op) =>
  ctx.call('POST', '/api/approvals', token, { tripId, capabilityPassed: true });
const settle = (tripId: string, token = op) =>
  ctx.call('POST', '/api/station-operators/settlements', token, { tripId });
const audited = async (action: string, entityId?: string) =>
  (await db.orm.public.AuditLog.where({ action, actorId: ctx.fx.operatorId }).all()).some(
    (a) => (!entityId || a.entityId === entityId) && (a.newValue as { stationId: string }).stationId === ctx.fx.originStationId,
  );

before(async () => {
  ctx = await createStationTestContext();
  op = ctx.tokens.operator;
});
afterEach(() => deleteStationTrips(ctx));
after(() => cleanupStationTestContext(ctx));

describe('Station Operator API', () => {
  it('signs in by email or phone and locks the account after five wrong passwords', async () => {
    const login = (identifier: string, password: string) =>
      ctx.call('POST', '/api/auth/login', undefined, { identifier, password });
    const { phone } = (await db.orm.public.StationOperator.where({ id: ctx.fx.operatorId }).first())!;
    for (const identifier of [ctx.operatorEmail, phone, `0${phone.slice(4)}`]) {
      const res = await login(identifier, STATION_PASSWORD);
      assert.equal(res.status, 200, identifier);
      assert.equal(res.body.data.user.role, 'STATION_OPERATOR');
      assert.equal(res.body.data.user.stationId, ctx.fx.originStationId);
      assert.equal(res.body.data.user.stationName, `Mercato-${ctx.fx.tag}`);
    }
    for (let i = 0; i < 4; i += 1) assert.equal((await login(ctx.operatorEmail, 'wrong')).status, 401);
    assert.equal((await login(ctx.operatorEmail, 'wrong')).status, 403);
    assert.equal((await login(ctx.operatorEmail, STATION_PASSWORD)).body.error!.code, 'ACCOUNT_LOCKED');
    await db.orm.public.StationOperator.where({ id: ctx.fx.operatorId }).update({ failedAttempts: 0, lockedUntil: null, updatedAt: new Date() });
  });

  it("shows today's trips of the own station only", async () => {
    const mine = await ctx.addTrip({ paidSeats: 2 });
    await ctx.addTrip({ otherStation: true });
    await ctx.addTrip({ at: new Date(Date.now() + 2 * DAY_MS) });
    const { data } = (await ctx.call('GET', '/api/station-operators/dashboard', op)).body;
    assert.deepEqual(data.queue.map((t: any) => t.id), [mine]);
    assert.deepEqual([data.kpis.departuresToday, data.kpis.pendingApprovals, data.kpis.totalBookedSeats], [1, 1, 2]);
    const [trip] = data.queue;
    assert.match(trip.plannedDeparture, /^\d{2}:\d{2}$/);
    assert.deepEqual([trip.appBookings, trip.walkInBookings, trip.fareEtb, trip.capacity], [2, 0, 650, 44]);

    const { items } = (await ctx.call('GET', '/api/trips', op)).body.data;
    assert.deepEqual(items.map((t: any) => t.id), [mine]);
    assert.equal((await ctx.call('GET', '/api/trips?corridor=nowhere', op)).body.data.total, 0);
    assert.equal((await ctx.call('GET', '/api/trips?status=Announced&plate=et-', op)).body.data.total, 1);
  });

  it('keeps operator endpoints for operators, and Federal Managers out of single trips', async () => {
    const tripId = await ctx.addTrip();
    assert.equal((await ctx.call('GET', '/api/station-operators/dashboard')).status, 401);
    for (const token of [ctx.tokens.driver, ctx.tokens.manager]) {
      assert.equal((await approve(tripId, token)).status, 403);
      assert.equal((await settle(tripId, token)).status, 403);
      assert.equal((await hold(tripId, ['01A'], token)).status, 403);
    }
    const { signAccessToken } = await import('../src/utils/jwt.js');
    const federal = signAccessToken({ sub: ctx.fx.fedMgrId, role: 'FEDERAL_MANAGER', name: 'F' });
    for (const path of ['/api/trips', `/api/trips/${tripId}`, '/api/drivers']) {
      assert.equal((await ctx.call('GET', path, federal)).status, 403, path);
    }
  });

  it('refuses to touch trips of another station', async () => {
    const tripId = await ctx.addTrip();
    const { otherOperator } = ctx.tokens;
    const held = (await hold(tripId, ['01A'])).body.data.reservations[0].id;
    for (const res of [
      await approve(tripId, otherOperator), await settle(tripId, otherOperator), await hold(tripId, ['01B'], otherOperator),
      await checkout([held], otherOperator), await ctx.call('GET', `/api/reservations/trip/${tripId}`, otherOperator),
    ]) {
      assert.equal(res.status, 403);
    }
    assert.equal((await ctx.call('GET', `/api/trips/${tripId}`, otherOperator)).status, 404);
  });

  it('approves a trip once, even when asked twice at the same time', async () => {
    const [tripId, second] = [await ctx.addTrip(), await ctx.addTrip()];
    const [a, b, c] = await Promise.all([approve(tripId), approve(tripId), approve(second)]);
    for (const res of [a, b, c]) assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(a.body.data.approvalCode, /^APR-\d{4}-\d{4,}$/);
    assert.equal(a.body.data.id, b.body.data.id);
    assert.notEqual(a.body.data.approvalCode, c.body.data.approvalCode);
    assert.equal((await db.orm.public.Trip.where({ id: tripId }).first())!.status, 'Approved');
    assert.ok(await audited('TRIP_APPROVED', a.body.data.id));
  });

  it('holds a trip whose driver has an expired license, and flags it', async () => {
    const tripId = await ctx.addTrip({ expiredDriver: true });
    const res = await approve(tripId);
    assert.equal(res.body.data.decision, 'Rejected');
    assert.match(res.body.data.approvalCode, /^HOLD-\d{4,}$/);
    const trip = (await ctx.call('GET', `/api/trips/${tripId}`, op)).body.data;
    assert.deepEqual([trip.status, trip.isFlagged, trip.flagResolution, trip.licenseValid], ['Rejected', true, 'open', false]);
    assert.equal((await settle(tripId)).body.error!.code, 'TRIP_FLAGGED');
    assert.equal((await approve(await ctx.addTrip({ status: 'Cancelled' }))).body.error!.code, 'TRIP_NOT_DECIDABLE');
  });

  it('never sells a seat twice, including seats booked in the passenger app', async () => {
    const tripId = await ctx.addTrip({ status: 'Boarding', paidSeats: 1 });
    const statuses = (await Promise.all([hold(tripId, ['03A']), hold(tripId, ['03A'])])).map((r) => r.status);
    assert.deepEqual(statuses.sort(), [201, 409]);
    const app = await hold(tripId, ['01A', '01B']);
    assert.equal(app.status, 409);
    assert.deepEqual((app.body.error!.details as any).conflictingSeats, ['01A']);
    assert.equal((await hold(tripId, ['12A'])).body.error!.code, 'INVALID_SEAT_NUMBER');
    const { items } = (await ctx.call('GET', `/api/reservations/trip/${tripId}`, op)).body.data;
    assert.deepEqual(items.map((r: any) => r.seatLabel), ['01A', '03A']);
  });

  it('refuses payment after the 10-minute hold has passed', async () => {
    const tripId = await ctx.addTrip({ status: 'Boarding' });
    const id = (await hold(tripId, ['03B'])).body.data.reservations[0].id;
    const { expiredIds } = await expireStaleSeatLocks(new Date(Date.now() + 11 * 60_000));
    assert.ok(expiredIds.includes(id));
    assert.equal((await checkout([id])).body.error!.code, 'LOCK_EXPIRED');
    assert.equal((await hold(tripId, ['03B'])).status, 201);
  });

  it('takes the official fare once per seat and pays the driver once per trip', async () => {
    const tripId = await ctx.addTrip({ status: 'Boarding' });
    const ids = (await hold(tripId, ['03C', '03D'])).body.data.reservations.map((r: any) => r.id);
    const receipts = await Promise.all([checkout(ids), checkout(ids)]);
    for (const res of receipts) {
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.totalAmountEtb, 1300);
    }
    const payments = (await db.orm.public.Payment.all()).filter((p) => ids.includes(p.reservationId));
    assert.equal(payments.length, 2);
    assert.ok(payments.every((p) => p.status === 'Paid' && p.collectedByOperatorId === ctx.fx.operatorId));

    const [a, b] = await Promise.all([settle(tripId), settle(tripId)]);
    assert.equal(a!.status, 201, JSON.stringify(a!.body));
    assert.equal(a!.body.data.id, b!.body.data.id);
    assert.match(a!.body.data.voucherNo, /^STL-\d{4}-\d{4,}$/);
    const { grossAmount, commissionAmount, gateLevyAmount, netAmount } = a!.body.data;
    assert.deepEqual([grossAmount, commissionAmount, gateLevyAmount, netAmount], [1300, 65, 150, 1085]);
    assert.deepEqual((await ctx.call('GET', '/api/station-operators/settlements', op)).body.data.items.map((s: any) => s.tripId), [tripId]);
    assert.equal((await ctx.call('GET', '/api/station-operators/settlements', ctx.tokens.otherOperator)).body.data.total, 0);
    assert.ok(await audited('SETTLEMENT_COMPLETED'));
  });

  it('registers a driver who can sign in with the PIN sent by SMS', async () => {
    clearRecentSimulatedSms();
    const { tag } = ctx.fx;
    const body = {
      name: 'Kassa Hailu', phone: uniquePhone('71').replace('+251', '0'), nationalId: `fan-${tag}`, licenseNo: `dl-${tag}`,
      licenseExpiry: '2035-09-01', routePermitExpiry: '2035-06-01', plateNo: `aa-${tag}`, seatCapacity: 45,
    };
    const res = await ctx.call('POST', '/api/drivers', op, body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { data } = res.body;
    assert.deepEqual([data.status, data.licenseExpiry, data.routePermitExpiry, data.plateNo], ['Active', '2035-09-01', '2035-06-01', `AA-${tag}`]);
    assert.ok(await audited('DRIVER_REGISTERED_BY_OPERATOR', data.id));

    const sms = getRecentSimulatedSms().find((m) => m.to === data.phone)!;
    const pin = /\b\d{6}\b/.exec(sms.message)![0];
    assert.ok(!JSON.stringify(res.body).includes(pin));
    assert.equal((await ctx.call('POST', '/api/auth/driver/login', undefined, { phone: data.phone, password: pin })).status, 200);

    assert.equal((await ctx.call('GET', `/api/drivers/nid/FAN-${tag}`, ctx.tokens.otherOperator)).body.data.id, data.id);
    assert.equal((await ctx.call('GET', '/api/drivers/nid/%25', op)).status, 404);
    const listed = async (token: string) => (await ctx.call('GET', `/api/drivers?search=${tag}`, token)).body.data.items.map((d: any) => d.id);
    assert.ok((await listed(op)).includes(data.id));
    assert.deepEqual(await listed(ctx.tokens.otherOperator), []);

    const again = (o: object) => ctx.call('POST', '/api/drivers', op, { ...body, phone: uniquePhone('72'), nationalId: `N-${tag}-9`, licenseNo: `L-${tag}-9`, plateNo: `P-${tag}-9`, ...o });
    for (const [field, code] of [['nationalId', 'DUPLICATE_NID'], ['licenseNo', 'DUPLICATE_LICENSE'], ['phone', 'DUPLICATE_PHONE'], ['plateNo', 'DUPLICATE_PLATE']] as const) {
      assert.equal((await again({ [field]: body[field] })).body.error!.code, code);
    }
    assert.equal((await again({ licenseExpiry: '2035-02-30' })).status, 400);
  });
});
