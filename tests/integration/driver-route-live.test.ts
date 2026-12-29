process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { runDriverMenu } from '../../src/adapters/ussdDriverMenu.js';
import { USSD_STRINGS } from '../../src/adapters/ussdTexts.js';
import { db } from '../../src/config/db.js';
import { expireStaleSeatLocks } from '../../src/jobs/seatLock.job.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  getEthiopianDate,
} from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { parseSeatLayout, USUAL_SEAT_LAYOUTS } from '../../src/utils/seatLayout.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

interface Demand {
  corridors: Array<{
    outbound: { routeId: string | null };
    returnDirection: { routeId: string | null };
  }>;
}
interface Me {
  assignedRoute: { id: string } | null;
  vehicles: Array<{ vehicleType: string | null; seatRows: unknown[] | null }>;
  compliance: { canAnnounceTrip: boolean; complianceErrors: Array<{ code: string }> };
}

describe('Registered route, minibus seats and live messages', () => {
  let fx: DriverTestFixtures;
  let driver: string;
  let passenger: string;
  let otherRouteId: string;
  let otherStationId: string;
  const tomorrow = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
  const at = (hour: number) => ethiopianDateHourToInstant(tomorrow, hour).toISOString();

  const announce = (routeId: string, hour: number) =>
    apiRequest<{ trip: { id: string; seatRows: unknown[] | null } }>(
      fx.baseUrl,
      'POST',
      '/api/trips',
      { token: driver, body: { routeId, vehicleId: fx.vehicleId, plannedDeparture: at(hour) } },
    );
  const setRoute = (assignedRouteId: string | null) =>
    db.orm.public.Driver.where({ id: fx.driverId }).update({ assignedRouteId });

  before(async () => {
    fx = await createDriverTestFixtures();
    driver = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      name: 'Fita',
    });
    passenger = signAccessToken({
      sub: fx.passengerId,
      role: 'PASSENGER',
      phone: fx.passengerPhone,
      name: 'Pax',
    });
    const now = new Date();
    const station = await db.orm.public.Station.create({
      name: `Adama-${fx.tag}`,
      city: `Adama-${fx.tag}`,
      regionId: fx.regionId,
      updatedAt: now,
    });
    otherStationId = station.id;
    // Starts at the same station, so only the full pair may match.
    const route = await db.orm.public.Route.create({
      originStationId: fx.originStationId,
      destinationStationId: station.id,
      officialFare: '220.00',
      distanceKm: 99,
      updatedAt: now,
    });
    otherRouteId = route.id;
  });

  afterEach(async () => {
    await setRoute(fx.outboundRouteId);
    await db.orm.public.Vehicle.where({ id: fx.vehicleId }).update({
      vehicleType: null,
      seatCapacity: 44,
      seatLayout: null,
    });
  });

  after(async () => {
    await db.orm.public.TripRequest.where({ routeId: otherRouteId }).deleteAll();
    await db.orm.public.Route.where({ id: otherRouteId }).delete();
    await db.orm.public.Station.where({ id: otherStationId }).delete();
    await cleanupDriverTestFixtures(fx);
    await closeTestServer(fx.server);
    await db.close();
  });

  it('shows a driver only the registered route, in both directions', async () => {
    const res = await apiRequest<Demand>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?date=${tomorrow}`,
      { token: driver },
    );
    assert.equal(res.body.data.corridors.length, 1);
    assert.equal(res.body.data.corridors[0]?.outbound.routeId, fx.outboundRouteId);
    assert.equal(res.body.data.corridors[0]?.returnDirection.routeId, fx.returnRouteId);

    const me = await apiRequest<Me>(fx.baseUrl, 'GET', '/api/drivers/me', { token: driver });
    assert.equal(me.body.data.assignedRoute?.id, fx.outboundRouteId);
  });

  it('refuses another route everywhere', async () => {
    const calls = [
      apiRequest(fx.baseUrl, 'GET', `/api/drivers/demand?routeId=${otherRouteId}`, {
        token: driver,
      }),
      announce(otherRouteId, 6),
      apiRequest(fx.baseUrl, 'POST', '/api/queue-requests', {
        token: driver,
        body: { routeId: otherRouteId, vehicleId: fx.vehicleId, plannedDeparture: at(6) },
      }),
    ];
    for (const res of await Promise.all(calls)) {
      assert.equal(res.status, 403);
      assert.equal(res.body.error?.code, 'ROUTE_NOT_ALLOWED');
    }
  });

  it('blocks a driver without a registered route until the station adds one', async () => {
    await setRoute(null);
    const [demand, me, trip] = await Promise.all([
      apiRequest<Demand>(fx.baseUrl, 'GET', '/api/drivers/demand', { token: driver }),
      apiRequest<Me>(fx.baseUrl, 'GET', '/api/drivers/me', { token: driver }),
      announce(fx.outboundRouteId, 6),
    ]);
    assert.deepEqual(demand.body.data.corridors, []);
    assert.equal(me.body.data.compliance.canAnnounceTrip, false);
    assert.ok(
      me.body.data.compliance.complianceErrors.some((e) => e.code === 'ROUTE_NOT_ASSIGNED'),
    );
    assert.equal(trip.body.error?.code, 'ROUTE_NOT_ASSIGNED');

    for (const lang of ['EN', 'AM', 'AO'] as const) {
      const t = USSD_STRINGS[lang];
      for (const tokens of [['1', '1'], ['2'], ['5', '1']]) {
        const answer = await runDriverMenu({
          driver: { id: fx.driverId, phone: fx.driverPhone },
          tokens,
          lang,
          t,
          sessionId: `route-${lang}-${tokens.join('')}`,
        });
        assert.equal(answer.response, t.errors.ROUTE_NOT_ASSIGNED);
      }
    }
  });

  it('offers only the registered route by USSD', async () => {
    const answer = await runDriverMenu({
      driver: { id: fx.driverId, phone: fx.driverPhone },
      tokens: ['2'],
      lang: 'EN',
      sessionId: 'route-list',
    });
    assert.ok(answer.response.includes(`Hawassa-${fx.tag}`));
    assert.ok(!answer.response.includes(`Adama-${fx.tag}`));
  });

  it('gives every app the real seat rows of the minibus', async () => {
    await db.orm.public.Vehicle.where({ id: fx.vehicleId }).update({
      vehicleType: 'MinibusStandard',
      seatCapacity: 11,
      seatLayout: USUAL_SEAT_LAYOUTS.MinibusStandard ?? null,
    });
    const rows = [
      { left: 0, right: 2, hasAisle: true, hasDriver: true },
      { left: 2, right: 1, hasAisle: true, hasDriver: false },
      { left: 2, right: 1, hasAisle: true, hasDriver: false },
      { left: 3, right: 0, hasAisle: false, hasDriver: false },
    ];
    const created = await announce(fx.outboundRouteId, 1);
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.data.trip.seatRows, rows);
    const id = created.body.data.trip.id;

    const [me, trips, manifest, seats] = await Promise.all([
      apiRequest<Me>(fx.baseUrl, 'GET', '/api/drivers/me', { token: driver }),
      apiRequest<{ trips: Array<{ id: string; seatRows: unknown }> }>(
        fx.baseUrl,
        'GET',
        '/api/drivers/trips',
        { token: driver },
      ),
      apiRequest<{ trip: { seatRows: unknown } }>(fx.baseUrl, 'GET', `/api/trips/${id}/manifest`, {
        token: driver,
      }),
      apiRequest<{ layout: { rows: unknown } }>(fx.baseUrl, 'GET', `/api/trips/${id}/seats`),
    ]);
    assert.equal(me.body.data.vehicles[0]?.vehicleType, 'MinibusStandard');
    assert.deepEqual(me.body.data.vehicles[0]?.seatRows, rows);
    assert.deepEqual(trips.body.data.trips.find((t) => t.id === id)?.seatRows, rows);
    assert.deepEqual(manifest.body.data.trip.seatRows, rows);
    assert.deepEqual(seats.body.data.layout.rows, rows);
  });

  it('ignores a layout that does not match the number of seats', () => {
    assert.equal(parseSeatLayout('0+2/2+1', 15), null);
    assert.equal(parseSeatLayout('0+2//3', 5), null);
    assert.equal(parseSeatLayout('two/3', 5), null);
    for (const layout of Object.values(USUAL_SEAT_LAYOUTS)) {
      const seats = layout.split(/[/+]/).reduce((sum, n) => sum + Number(n), 0);
      assert.ok(parseSeatLayout(layout, seats));
    }
  });

  /** Collects the live messages of one connection. */
  async function listen(token: string) {
    const abort = new AbortController();
    const res = await fetch(`${fx.baseUrl}/api/drivers/live`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: abort.signal,
    });
    let text = '';
    void (async () => {
      const decoder = new TextDecoder();
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        text += decoder.decode(chunk, { stream: true });
      }
    })().catch(() => undefined);
    const waitFor = async (part: string) => {
      for (let i = 0; i < 100 && !text.includes(part); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.ok(text.includes(part), `no "${part}" in: ${text}`);
      const received = text;
      text = '';
      return received;
    };
    return { res, waitFor, close: () => abort.abort() };
  }

  it('tells the driver at once when a seat is held, released or expires', async () => {
    const trip = await announce(fx.outboundRouteId, 10);
    const tripId = trip.body.data.trip.id;
    const live = await listen(driver);
    try {
      assert.match(live.res.headers.get('content-type') ?? '', /^text\/event-stream/);
      await live.waitFor('event: ready');

      const hold = () =>
        apiRequest<{ reservation: { id: string } }>(
          fx.baseUrl,
          'POST',
          '/api/reservations/hold',
          { token: passenger, body: { tripId, seatNo: 5 } },
        );
      const held = await hold();
      assert.equal(held.status, 201);
      await live.waitFor(`{"type":"trip","tripId":"${tripId}"}`);

      const id = held.body.data.reservation.id;
      await apiRequest(fx.baseUrl, 'DELETE', `/api/reservations/release/${id}`, {
        token: passenger,
      });
      await live.waitFor(tripId);

      await hold();
      await live.waitFor(tripId);
      await expireStaleSeatLocks(new Date(Date.now() + 60 * 60_000));
      await live.waitFor(tripId);
    } finally {
      live.close();
    }
  });

  it('tells about new waiting people on the own route only, and about a sent queue request', async () => {
    const live = await listen(driver);
    try {
      await live.waitFor('event: ready');
      const request = (routeId: string) =>
        apiRequest(fx.baseUrl, 'POST', '/api/passengers/trip-requests', {
          token: passenger,
          body: { routeId, requestedDate: at(14), seatsRequested: 2 },
        });
      const other = await request(otherRouteId);
      assert.equal(other.status, 201);
      await request(fx.returnRouteId);
      const received = await live.waitFor(
        `{"type":"demand","routeId":"${fx.returnRouteId}"}`,
      );
      assert.ok(!received.includes(otherRouteId));

      const sent = await apiRequest(fx.baseUrl, 'POST', '/api/queue-requests', {
        token: driver,
        body: { routeId: fx.returnRouteId, vehicleId: fx.vehicleId, plannedDeparture: ethiopianDateHourToInstant(tomorrow, 23).toISOString() },
      });
      assert.equal(sent.status, 201);
      await live.waitFor('{"type":"queue-request"');
    } finally {
      live.close();
    }
  });

  it('is only for signed-in drivers', async () => {
    const [none, pax] = await Promise.all([
      apiRequest(fx.baseUrl, 'GET', '/api/drivers/live'),
      apiRequest(fx.baseUrl, 'GET', '/api/drivers/live', { token: passenger }),
    ]);
    assert.equal(none.status, 401);
    assert.equal(pax.status, 403);
  });
});
