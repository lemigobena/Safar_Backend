process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { clearRecentSimulatedSms, getRecentSimulatedSms } from '../../src/adapters/sms.js';
import { runDriverMenu } from '../../src/adapters/ussdDriverMenu.js';
import { USSD_STRINGS } from '../../src/adapters/ussdTexts.js';
import { db } from '../../src/config/db.js';
import type {
  QueueRequestView,
  StationQueueRequestView,
} from '../../src/modules/queue-requests/queue-requests.service.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  getEthiopianDate,
} from '../../src/utils/ethiopianTime.js';
import { type LanguageCode, signAccessToken } from '../../src/utils/jwt.js';
import { resetUssdIdempotencyStore } from '../../src/utils/ussdIdempotency.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
  uniquePhone,
} from './helpers/driverTestContext.js';

const HOUR_MS = 60 * 60_000;

describe('Queue requests', () => {
  let fx: DriverTestFixtures;
  let driverToken: string;
  let operatorToken: string;
  let otherDriver: { id: string; vehicleId: string; token: string };
  let otherOperatorId: string;
  const tomorrow = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
  const at = (hour: number) => ethiopianDateHourToInstant(tomorrow, hour).toISOString();

  type One = { request: QueueRequestView };
  type Decision = One & { trip: { id: string; status: string } | null };

  const ask = (hour: number, token = driverToken, body: Record<string, unknown> = {}) =>
    apiRequest<One>(fx.baseUrl, 'POST', '/api/queue-requests', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: at(hour),
        ...body,
      },
    });
  const decide = (id: string, body: unknown, token = operatorToken) =>
    apiRequest<Decision>(fx.baseUrl, 'POST', `/api/queue-requests/${id}/decision`, { token, body });
  const cancel = (id: string, token = driverToken) =>
    apiRequest<One>(fx.baseUrl, 'POST', `/api/queue-requests/${id}/cancel`, { token });
  const tripsOnRoute = () =>
    db.orm.public.Trip.where({ routeId: fx.outboundRouteId }).all();

  before(async () => {
    fx = await createDriverTestFixtures();
    const now = new Date();
    driverToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      name: 'Fita',
    });
    // Station sign-in issues ids from the in-memory store, so only the email matches here.
    operatorToken = signAccessToken({
      sub: 'op-mercato-01',
      role: 'STATION_OPERATOR',
      name: 'Op',
      email: `op-${fx.tag}@safar.test`,
      stationId: 'stn-mercato-01',
    });
    const phone = uniquePhone('41');
    const driver = await db.orm.public.Driver.create({
      name: `Other-${fx.tag}`,
      phone,
      passwordHash: 'x',
      nationalId: `NID-${fx.tag}-3`,
      licenseNo: `LIC-${fx.tag}-3`,
      licenseExpiry: new Date(now.getTime() + 400 * 24 * HOUR_MS),
      registeredByOperatorId: fx.operatorId,
      assignedRouteId: fx.outboundRouteId,
      updatedAt: now,
    });
    const vehicle = await db.orm.public.Vehicle.create({
      plateNo: `ET-${fx.tag}-3`,
      seatCapacity: 15,
      permitExpiry: new Date(now.getTime() + 400 * 24 * HOUR_MS),
      driverId: driver.id,
      updatedAt: now,
    });
    otherDriver = {
      id: driver.id,
      vehicleId: vehicle.id,
      token: signAccessToken({ sub: driver.id, role: 'DRIVER', phone, name: 'Other' }),
    };
    const other = await db.orm.public.StationOperator.create({
      name: `OtherOp-${fx.tag}`,
      phone: uniquePhone('42'),
      email: `other-op-${fx.tag}@safar.test`,
      passwordHash: 'x',
      assignedStationId: fx.destStationId,
      registeredByManagerId: fx.stnMgrId,
      updatedAt: now,
    });
    otherOperatorId = other.id;
  });

  beforeEach(async () => {
    clearRecentSimulatedSms();
    resetUssdIdempotencyStore();
    await db.orm.public.TripRequest.create({
      passengerId: fx.passengerId,
      routeId: fx.outboundRouteId,
      requestedDate: new Date(at(8)),
      seatsRequested: 14,
      channel: 'Mobile',
    });
  });

  afterEach(async () => {
    await db.orm.public.QueueRequest.where({ routeId: fx.outboundRouteId }).deleteAll();
    await db.orm.public.Trip.where({ routeId: fx.outboundRouteId }).deleteAll();
    await db.orm.public.TripRequest.where({ routeId: fx.outboundRouteId }).deleteAll();
    await db.orm.public.Vehicle.where({ id: fx.vehicleId }).update({
      permitExpiry: new Date(Date.now() + 365 * 24 * HOUR_MS),
    });
  });

  after(async () => {
    await db.orm.public.Vehicle.where({ id: otherDriver.vehicleId }).deleteAll();
    await db.orm.public.Driver.where({ id: otherDriver.id }).deleteAll();
    await db.orm.public.StationOperator.where({ id: otherOperatorId }).deleteAll();
    await db.orm.public.AuditLog.where({ actorId: otherDriver.id }).deleteAll();
    await cleanupDriverTestFixtures(fx);
    await closeTestServer(fx.server);
    await db.close();
  });

  it('asks without creating a trip, and shows the request to the driver and their station', async () => {
    const res = await ask(9);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.request.status, 'Pending');
    assert.equal(res.body.data.request.waitingSeats, 14);
    assert.equal(res.body.data.request.tripId, null);
    assert.equal((await tripsOnRoute()).length, 0);

    const mine = await apiRequest<{ requests: QueueRequestView[] }>(
      fx.baseUrl, 'GET', '/api/queue-requests', { token: driverToken },
    );
    assert.deepEqual(mine.body.data.requests.map((r) => r.id), [res.body.data.request.id]);
    const others = await apiRequest<{ requests: QueueRequestView[] }>(
      fx.baseUrl, 'GET', '/api/queue-requests', { token: otherDriver.token },
    );
    assert.deepEqual(others.body.data.requests, []);

    const station = await apiRequest<{ requests: StationQueueRequestView[] }>(
      fx.baseUrl, 'GET', '/api/queue-requests?status=Pending', { token: operatorToken },
    );
    const [listed] = station.body.data.requests;
    assert.equal(station.body.data.requests.length, 1);
    assert.equal(listed?.driver.phone, fx.driverPhone);
    assert.equal(listed?.waitingSeatsNow, 14);
    assert.equal(listed?.approvedSeats, 0);
  });

  it('refuses a queue where nobody is waiting', async () => {
    const res = await ask(9, driverToken, { routeId: fx.returnRouteId });
    assert.equal(res.status, 409);
    assert.equal(res.body.error?.code, 'QUEUE_EMPTY');
  });

  it('refuses a second request or an announced trip at the same time', async () => {
    assert.equal((await ask(9)).status, 201);
    const again = await ask(10);
    assert.equal(again.status, 409);
    assert.equal(again.body.error?.code, 'QUEUE_REQUEST_OVERLAP');

    const announced = await apiRequest(fx.baseUrl, 'POST', '/api/trips', {
      token: otherDriver.token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: otherDriver.vehicleId,
        plannedDeparture: at(9),
      },
    });
    assert.equal(announced.status, 201);
    const overlap = await ask(10, otherDriver.token, { vehicleId: otherDriver.vehicleId });
    assert.equal(overlap.status, 409);
    assert.equal(overlap.body.error?.code, 'TRIP_OVERLAP');
  });

  it('keeps only one of two requests sent at the same moment', async () => {
    const results = await Promise.all([ask(9), ask(9)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  });

  it('turns an approved request into one bookable trip, with an alert and an SMS', async () => {
    const { id } = (await ask(9)).body.data.request;
    const [first, second] = await Promise.all([
      decide(id, { decision: 'Approved' }),
      decide(id, { decision: 'Approved' }),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409]);
    const ok = first.status === 200 ? first : second;
    assert.equal(ok.body.data.request.status, 'Approved');
    assert.equal(ok.body.data.trip?.status, 'Announced');

    const trips = await tripsOnRoute();
    assert.equal(trips.length, 1);
    assert.equal(trips[0]?.id, ok.body.data.request.tripId);
    assert.equal(trips[0]?.driverId, fx.driverId);
    assert.equal(trips[0]?.plannedDeparture.toISOString(), at(9));

    const search = await apiRequest<Array<{ id: string }>>(
      fx.baseUrl, 'GET', `/api/passengers/trips?origin=Addis-${fx.tag}&date=${tomorrow}`,
    );
    assert.deepEqual(search.body.data.map((t) => t.id), [trips[0]?.id]);

    const alerts = await apiRequest<{ alerts: Array<{ type: string; tripId: string | null }> }>(
      fx.baseUrl, 'GET', '/api/drivers/alerts', { token: driverToken },
    );
    const alert = alerts.body.data.alerts.find((a) => a.type === 'QUEUE_APPROVED');
    assert.equal(alert?.tripId, trips[0]?.id);
    assert.equal(getRecentSimulatedSms().filter((s) => s.to === fx.driverPhone).length, 1);

    const audits = await db.orm.public.AuditLog.where({ entityId: id }).all();
    assert.deepEqual(
      audits.map((a) => [a.action, a.actorId]).sort(),
      [['QUEUE_REQUESTED', fx.driverId], ['QUEUE_REQUEST_APPROVED', fx.operatorId]].sort(),
    );
    const station = await apiRequest<{ requests: StationQueueRequestView[] }>(
      fx.baseUrl, 'GET', '/api/queue-requests', { token: operatorToken },
    );
    assert.equal(station.body.data.requests[0]?.approvedSeats, 44);
  });

  it('rejects only with a reason, and creates no trip', async () => {
    const { id } = (await ask(9)).body.data.request;
    assert.equal((await decide(id, { decision: 'Rejected' })).status, 400);
    const res = await decide(id, { decision: 'Rejected', reason: 'Enough minibuses' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.request.rejectionReason, 'Enough minibuses');
    assert.equal(res.body.data.trip, null);
    assert.equal((await tripsOnRoute()).length, 0);
    assert.match(getRecentSimulatedSms().at(-1)?.message ?? '', /Enough minibuses/);
    const alerts = await apiRequest<{ alerts: Array<{ type: string; reason: string | null }> }>(
      fx.baseUrl, 'GET', '/api/drivers/alerts', { token: driverToken },
    );
    assert.equal(
      alerts.body.data.alerts.find((a) => a.type === 'QUEUE_REJECTED')?.reason,
      'Enough minibuses',
    );
    assert.equal((await ask(9)).status, 201, 'the driver can ask again');
  });

  it('checks the trip rules again when approving', async () => {
    const { id } = (await ask(9)).body.data.request;
    const trip = await apiRequest<{ trip?: { id: string }; id?: string }>(
      fx.baseUrl, 'POST', '/api/trips', {
        token: driverToken,
        body: { routeId: fx.outboundRouteId, vehicleId: fx.vehicleId, plannedDeparture: at(10) },
      },
    );
    assert.equal(trip.status, 201);
    const overlap = await decide(id, { decision: 'Approved' });
    assert.equal(overlap.body.error?.code, 'TRIP_OVERLAP');
    await db.orm.public.Trip.where({ routeId: fx.outboundRouteId }).deleteAll();

    await db.orm.public.Vehicle.where({ id: fx.vehicleId }).update({
      permitExpiry: new Date(Date.now() - HOUR_MS),
    });
    const permit = await decide(id, { decision: 'Approved' });
    assert.equal(permit.body.error?.code, 'PERMIT_EXPIRED');
    const row = await db.orm.public.QueueRequest.where({ id }).first();
    assert.equal(row?.status, 'Pending');
    assert.equal((await tripsOnRoute()).length, 0);
  });

  it('only lets the operator of the departure station decide', async () => {
    const { id } = (await ask(9)).body.data.request;
    const token = signAccessToken({ sub: otherOperatorId, role: 'STATION_OPERATOR', name: 'O' });
    const res = await decide(id, { decision: 'Approved' }, token);
    assert.equal(res.status, 403);
    assert.equal(res.body.error?.code, 'STATION_SCOPE_VIOLATION');
    assert.equal((await decide(id, { decision: 'Approved' }, driverToken)).status, 403);
    const unknown = signAccessToken({ sub: 'nobody', role: 'STATION_OPERATOR', name: 'O' });
    const refused = await decide(id, { decision: 'Approved' }, unknown);
    assert.equal(refused.body.error?.code, 'OPERATOR_NOT_REGISTERED');
  });

  it('lets only the asking driver cancel, and only while waiting', async () => {
    const { id } = (await ask(9)).body.data.request;
    assert.equal((await cancel(id, otherDriver.token)).status, 404);
    const res = await cancel(id);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.request.status, 'Cancelled');
    assert.equal((await cancel(id)).body.error?.code, 'QUEUE_REQUEST_CLOSED');
    assert.equal(
      (await decide(id, { decision: 'Approved' })).body.error?.code,
      'QUEUE_REQUEST_CLOSED',
    );
    assert.equal((await tripsOnRoute()).length, 0);
  });

  it('expires when nobody answers before departure', async () => {
    const { id } = (await ask(9)).body.data.request;
    await db.orm.public.QueueRequest.where({ id }).update({
      plannedDeparture: new Date(Date.now() - 60_000),
    });
    const mine = await apiRequest<{ requests: QueueRequestView[] }>(
      fx.baseUrl, 'GET', '/api/queue-requests?status=Expired', { token: driverToken },
    );
    assert.deepEqual(mine.body.data.requests.map((r) => r.id), [id]);
    const res = await decide(id, { decision: 'Approved' });
    assert.equal(res.body.error?.code, 'QUEUE_REQUEST_EXPIRED');
  });

  for (const lang of ['EN', 'AM', 'AO'] as const satisfies readonly LanguageCode[]) {
    it(`asks for a queue and cancels it by USSD (${lang})`, async () => {
      const t = USSD_STRINGS[lang];
      const dial = (sessionId: string, tokens: string[]) =>
        runDriverMenu({
          driver: { id: fx.driverId, phone: fx.driverPhone },
          tokens,
          lang,
          sessionId,
        });

      assert.match((await dial('q1', [])).response, /\n5\. /);
      const list = await dial('q1', ['5', '1', '2']);
      const line = list.response.split('\n').find((l) => l.includes(`Addis-${fx.tag} ->`));
      assert.match(line ?? '', /: 14$/);
      const number = line?.split('.')[0] ?? '';
      const tokens = ['5', '1', '2', number, '0900'];
      const confirm = await dial('q1', tokens);
      assert.equal(confirm.type, 'CON');
      assert.match(confirm.response, /14/);
      assert.equal((await dial('q1', [...tokens, '2'])).response, t.nothingChanged);
      const sent = await dial('q1', [...tokens, '1']);
      assert.equal(sent.type, 'END');
      const [row] = await db.orm.public.QueueRequest.where({ driverId: fx.driverId }).all();
      assert.equal(row?.status, 'Pending');
      assert.equal(row?.channel, 'USSD');
      assert.equal(row?.plannedDeparture.toISOString(), at(9));
      assert.equal((await tripsOnRoute()).length, 0);

      const mine = await dial('q2', ['5', '2']);
      assert.ok(mine.response.includes(t.queueRequestStatuses.Pending));
      await dial('q2', ['5', '2', '1']);
      assert.equal((await dial('q2', ['5', '2', '1', '1'])).response, t.queueRequestCancelled);
      assert.equal((await dial('q3', ['5', '2'])).response, t.noQueueRequests);
    });
  }
});
