process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import {
  clearRecentSimulatedSms,
  getRecentSimulatedSms,
} from '../../src/adapters/ussdSms.adapter.js';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  formatEthiopianDateTime,
  getEthiopianDate,
} from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

let fx: DriverTestFixtures;
let driverToken = '';
let ussdHeaders: Record<string, string> = {};

describe('Ethiopian Time (EAT / UTC+3) Integration', () => {
  before(async () => {
    clearRecentSimulatedSms();
    assert.ok(env.USSD_GATEWAY_SECRET, 'USSD_GATEWAY_SECRET must be set for tests');
    ussdHeaders = { 'X-USSD-Gateway-Secret': env.USSD_GATEWAY_SECRET };
    fx = await createDriverTestFixtures();
    driverToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: `Fita-${fx.tag}`,
    });
  });

  after(async () => {
    await closeTestServer(fx.server);
    await cleanupDriverTestFixtures(fx);
    const remainingRequests = await db.orm.public.TripRequest.where({
      passengerId: fx.passengerId,
    }).all();
    assert.equal(remainingRequests.length, 0);
    await db.close();
  });

  it('places an 01:30 EAT request on the Ethiopian date in 00-02h and not the previous day', async () => {
    const targetDate = '2030-12-25';
    const dayBefore = '2030-12-24';
    const requestedAt0130Eat = ethiopianDateHourToInstant(targetDate, 1, 30);

    await db.orm.public.TripRequest.create({
      passengerId: fx.passengerId,
      routeId: fx.outboundRouteId,
      requestedDate: requestedAt0130Eat,
      seatsRequested: 4,
      channel: 'Mobile',
    });

    const onDateRes = await apiRequest<{
      date: string;
      selectedCorridor: {
        outbound: {
          requestedSeats: number;
          totalWaiting: number;
          timeWindows: Array<{
            windowKey: string;
            label: string;
            requestedSeats: number;
          }>;
        };
      };
    }>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?routeId=${fx.outboundRouteId}&date=${targetDate}`,
      { token: driverToken },
    );

    assert.equal(onDateRes.status, 200);
    assert.equal(onDateRes.body.data.date, targetDate);
    assert.equal(onDateRes.body.data.selectedCorridor.outbound.requestedSeats, 4);
    assert.equal(onDateRes.body.data.selectedCorridor.outbound.timeWindows.length, 1);
    assert.equal(onDateRes.body.data.selectedCorridor.outbound.timeWindows[0]?.windowKey, '00-02');
    assert.equal(onDateRes.body.data.selectedCorridor.outbound.timeWindows[0]?.label, '00–02h');
    assert.equal(onDateRes.body.data.selectedCorridor.outbound.timeWindows[0]?.requestedSeats, 4);

    const dayBeforeRes = await apiRequest<{
      date: string;
      selectedCorridor: {
        outbound: {
          requestedSeats: number;
          timeWindows: Array<{ windowKey: string }>;
        };
      };
    }>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?routeId=${fx.outboundRouteId}&date=${dayBefore}`,
      { token: driverToken },
    );

    assert.equal(dayBeforeRes.status, 200);
    assert.equal(dayBeforeRes.body.data.date, dayBefore);
    assert.equal(dayBeforeRes.body.data.selectedCorridor.outbound.requestedSeats, 0);
    assert.equal(dayBeforeRes.body.data.selectedCorridor.outbound.timeWindows.length, 0);
  });

  it('filters demand by Ethiopian time window', async () => {
    const filterDate = '2030-12-26';
    await db.orm.public.TripRequest.create({
      passengerId: fx.passengerId,
      routeId: fx.outboundRouteId,
      requestedDate: ethiopianDateHourToInstant(filterDate, 1, 30),
      seatsRequested: 5,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passengerId,
      routeId: fx.outboundRouteId,
      requestedDate: ethiopianDateHourToInstant(filterDate, 23, 30),
      seatsRequested: 2,
      channel: 'USSD',
    });

    const morningWindowRes = await apiRequest<{
      window: string | null;
      selectedCorridor: {
        outbound: {
          requestedSeats: number;
          timeWindows: Array<{ windowKey: string; requestedSeats: number }>;
        };
      };
    }>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?routeId=${fx.outboundRouteId}&date=${filterDate}&window=00-02`,
      { token: driverToken },
    );

    assert.equal(morningWindowRes.status, 200);
    assert.equal(morningWindowRes.body.data.window, '00-02');
    assert.equal(morningWindowRes.body.data.selectedCorridor.outbound.requestedSeats, 5);
    assert.equal(morningWindowRes.body.data.selectedCorridor.outbound.timeWindows.length, 1);
    assert.equal(
      morningWindowRes.body.data.selectedCorridor.outbound.timeWindows[0]?.windowKey,
      '00-02',
    );

    const lateWindowRes = await apiRequest<{
      selectedCorridor: {
        outbound: {
          requestedSeats: number;
          timeWindows: Array<{ windowKey: string; requestedSeats: number }>;
        };
      };
    }>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?routeId=${fx.outboundRouteId}&date=${filterDate}&window=22-24`,
      { token: driverToken },
    );

    assert.equal(lateWindowRes.status, 200);
    assert.equal(lateWindowRes.body.data.selectedCorridor.outbound.requestedSeats, 2);
    assert.equal(lateWindowRes.body.data.selectedCorridor.outbound.timeWindows.length, 1);
    assert.equal(
      lateWindowRes.body.data.selectedCorridor.outbound.timeWindows[0]?.windowKey,
      '22-24',
    );

    const emptyWindowRes = await apiRequest<{
      selectedCorridor: { outbound: { requestedSeats: number } };
    }>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?routeId=${fx.outboundRouteId}&date=${filterDate}&window=08-10`,
      { token: driverToken },
    );

    assert.equal(emptyWindowRes.status, 200);
    assert.equal(emptyWindowRes.body.data.selectedCorridor.outbound.requestedSeats, 0);
  });

  it('filters driver trips by Ethiopian calendar date while keeping ISO 8601 UTC responses', async () => {
    const tripDate = addDaysToEthiopianDate(getEthiopianDate(new Date()), 30);
    const dayBefore = addDaysToEthiopianDate(tripDate, -1);
    const plannedDep = ethiopianDateHourToInstant(tripDate, 1, 30);

    // Licence and permit must be valid on the day of the trip.
    const validUntil = new Date(plannedDep.getTime() + 180 * 24 * 60 * 60_000);
    await db.orm.public.Driver.where({ id: fx.driverId }).update({
      licenseExpiry: validUntil,
      updatedAt: new Date(),
    });
    await db.orm.public.Vehicle.where({ id: fx.vehicleId }).update({
      permitExpiry: validUntil,
      updatedAt: new Date(),
    });

    const createRes = await apiRequest<{
      trip: { id: string; plannedDeparture: string };
    }>(fx.baseUrl, 'POST', '/api/trips', {
      token: driverToken,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: plannedDep.toISOString(),
        offeredSeats: 44,
        channel: 'Mobile',
      },
    });

    assert.equal(createRes.status, 201);
    assert.equal(createRes.body.data.trip.plannedDeparture, plannedDep.toISOString());
    const tripId = createRes.body.data.trip.id;

    const matchingTripsRes = await apiRequest<{
      trips: Array<{ id: string; plannedDeparture: string }>;
    }>(fx.baseUrl, 'GET', `/api/trips?date=${tripDate}`, { token: driverToken });

    assert.equal(matchingTripsRes.status, 200);
    assert.ok(matchingTripsRes.body.data.trips.some((t) => t.id === tripId));

    const driverRouteTripsRes = await apiRequest<{
      trips: Array<{ id: string }>;
    }>(fx.baseUrl, 'GET', `/api/drivers/trips?date=${tripDate}`, { token: driverToken });

    assert.equal(driverRouteTripsRes.status, 200);
    assert.ok(driverRouteTripsRes.body.data.trips.some((t) => t.id === tripId));

    const prevDayTripsRes = await apiRequest<{
      trips: Array<{ id: string }>;
    }>(fx.baseUrl, 'GET', `/api/trips?date=${dayBefore}`, { token: driverToken });

    assert.equal(prevDayTripsRes.status, 200);
    assert.equal(prevDayTripsRes.body.data.trips.some((t) => t.id === tripId), false);
  });

  it('returns 400 validation error for impossible or malformed dates', async () => {
    const invalidDates = ['2026-02-30', '2026-02-29', '2026-13-01', '2026-04-31', 'invalid'];

    for (const badDate of invalidDates) {
      const demandRes = await apiRequest(
        fx.baseUrl,
        'GET',
        `/api/drivers/demand?date=${badDate}`,
        { token: driverToken },
      );
      assert.equal(demandRes.status, 400);
      assert.equal(demandRes.body.error?.code, 'VALIDATION_ERROR');

      const tripsRes = await apiRequest(
        fx.baseUrl,
        'GET',
        `/api/trips?date=${badDate}`,
        { token: driverToken },
      );
      assert.equal(tripsRes.status, 400);
      assert.equal(tripsRes.body.error?.code, 'VALIDATION_ERROR');

      const driverTripsRes = await apiRequest(
        fx.baseUrl,
        'GET',
        `/api/drivers/trips?date=${badDate}`,
        { token: driverToken },
      );
      assert.equal(driverTripsRes.status, 400);
      assert.equal(driverTripsRes.body.error?.code, 'VALIDATION_ERROR');
    }
  });

  it('schedules tomorrow 08:00 in EAT via USSD and shows EAT in the SMS', async () => {
    clearRecentSimulatedSms();

    const menuRes = await apiRequest<{ type: string; response: string }>(
      fx.baseUrl,
      'POST',
      '/api/ussd/session',
      {
        headers: ussdHeaders,
        body: {
          sessionId: `ussd-eat-${fx.tag}-1`,
          phoneNumber: fx.driverPhone,
          text: '2*1',
          serviceCode: '*842*4#',
        },
      },
    );

    assert.equal(menuRes.status, 200);
    assert.equal(menuRes.body.data.type, 'CON');
    assert.ok(menuRes.body.data.response.includes('Tomorrow'));
    assert.equal(menuRes.body.data.response.includes('UTC'), false);

    const beforeDay = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
    const announceRes = await apiRequest<{ type: string; response: string }>(
      fx.baseUrl,
      'POST',
      '/api/ussd/session',
      {
        headers: ussdHeaders,
        body: {
          sessionId: `ussd-eat-${fx.tag}-2`,
          phoneNumber: fx.driverPhone,
          text: '2*1*2*0800*1*1',
          serviceCode: '*842*4#',
        },
      },
    );
    const afterDay = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);

    assert.equal(announceRes.status, 200);
    assert.equal(announceRes.body.data.type, 'END');
    assert.ok(announceRes.body.data.response.includes('Trip announced'));
    assert.ok(announceRes.body.data.response.includes('08:00'));
    assert.equal(announceRes.body.data.response.includes('UTC'), false);

    const smsList = getRecentSimulatedSms();
    assert.ok(smsList.length >= 1);
    const lastSms = smsList[smsList.length - 1];
    assert.ok(lastSms);
    assert.ok(lastSms.message.includes('08:00 EAT'));
    assert.equal(lastSms.message.includes('UTC'), false);

    const tripsRes = await apiRequest<{
      trips: Array<{ id: string; plannedDeparture: string }>;
    }>(fx.baseUrl, 'GET', '/api/trips', { token: driverToken });
    assert.equal(tripsRes.status, 200);
    const matchingEatTrip = tripsRes.body.data.trips.find((t) => {
      const formatted = formatEthiopianDateTime(new Date(t.plannedDeparture));
      return formatted === `${beforeDay} 08:00 EAT` || formatted === `${afterDay} 08:00 EAT`;
    });
    assert.ok(matchingEatTrip, 'Expected USSD announcement to be scheduled at 08:00 EAT tomorrow');
  });
});
