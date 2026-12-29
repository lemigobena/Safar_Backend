process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  formatEthiopianDateTime,
  getEthiopianDate,
} from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import { calculateTripDurationMs } from '../../src/utils/tripDuration.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
  uniquePhone,
} from './helpers/driverTestContext.js';

interface TripResponseView {
  id: string;
  routeId: string;
  origin: string;
  originStationName: string;
  destination: string;
  destinationStationName: string;
  stationId: string;
  stationName: string;
  vehicleId: string;
  plateNo: string;
  plannedDeparture: string;
  actualDeparture: string | null;
  status: string;
  isFlagged: boolean;
  delayOrCancelNote: string | null;
  officialFareEtb: number;
  capacity: number;
  offeredSeats: number;
  bookedSeats: number;
  lockedSeats: number;
  availableSeats: number;
  approvalCode: string | null;
  approvalDecision: string | null;
  approvalReason: string | null;
  channelSync: readonly string[];
}

interface ExtraCleanupIds {
  stationIds: string[];
  routeIds: string[];
  driverIds: string[];
  vehicleIds: string[];
  tripIds: string[];
}

function makeEmptyExtraIds(): ExtraCleanupIds {
  return {
    stationIds: [],
    routeIds: [],
    driverIds: [],
    vehicleIds: [],
    tripIds: [],
  };
}

function makeDriverToken(driverId: string, phone: string, name: string): string {
  return signAccessToken({
    sub: driverId,
    role: 'DRIVER',
    phone,
    preferredLang: 'EN',
    name,
  });
}

async function registerOnRoute(driverId: string, routeId: string): Promise<void> {
  await db.orm.public.Driver.where({ id: driverId }).update({ assignedRouteId: routeId });
}

async function cleanupExtraFixtures(extra: ExtraCleanupIds): Promise<void> {
  const driverTrips =
    extra.driverIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.driverId.in(extra.driverIds)).all()
      : [];
  const vehicleTrips =
    extra.vehicleIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.vehicleId.in(extra.vehicleIds)).all()
      : [];
  const routeTrips =
    extra.routeIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.routeId.in(extra.routeIds)).all()
      : [];

  const allTripIds = Array.from(
    new Set([
      ...extra.tripIds,
      ...driverTrips.map((t) => t.id),
      ...vehicleTrips.map((t) => t.id),
      ...routeTrips.map((t) => t.id),
    ]),
  );

  const auditEntityIds = [...extra.driverIds, ...allTripIds];
  if (auditEntityIds.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.entityId.in(auditEntityIds)).deleteAll();
  }
  if (extra.driverIds.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.actorId.in(extra.driverIds)).deleteAll();
  }

  if (allTripIds.length > 0) {
    await db.orm.public.Approval.where((a) => a.tripId.in(allTripIds)).deleteAll();
    await db.orm.public.DriverSettlement.where((s) => s.tripId.in(allTripIds)).deleteAll();
    await db.orm.public.Trip.where((t) => t.id.in(allTripIds)).deleteAll();
  }
  if (extra.routeIds.length > 0) {
    await db.orm.public.TripRequest.where((r) => r.routeId.in(extra.routeIds)).deleteAll();
  }
  if (extra.vehicleIds.length > 0) {
    await db.orm.public.Vehicle.where((v) => v.id.in(extra.vehicleIds)).deleteAll();
  }
  if (extra.driverIds.length > 0) {
    await db.orm.public.Driver.where((d) => d.id.in(extra.driverIds)).deleteAll();
  }
  if (extra.routeIds.length > 0) {
    await db.orm.public.Driver.where((d) => d.assignedRouteId.in(extra.routeIds)).updateAll({
      assignedRouteId: null,
    });
    await db.orm.public.Route.where((r) => r.id.in(extra.routeIds)).deleteAll();
  }
  if (extra.stationIds.length > 0) {
    await db.orm.public.Station.where((s) => s.id.in(extra.stationIds)).deleteAll();
  }
}

describe('Round-trip announcement & corridor demand duration integration', () => {
  let fx: DriverTestFixtures | null = null;
  let extra: ExtraCleanupIds = makeEmptyExtraIds();

  beforeEach(async () => {
    resetLoginRateLimit();
    extra = makeEmptyExtraIds();
    fx = await createDriverTestFixtures();
  });

  afterEach(async () => {
    resetLoginRateLimit();
    await cleanupExtraFixtures(extra);
    if (fx) {
      const currentFx = fx;
      fx = null;
      await cleanupDriverTestFixtures(currentFx);
      await closeTestServer(currentFx.server);
    }
  });

  after(async () => {
    await db.close();
  });

  it('saves both going and return trips with swapped stations and paired audit rows', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(Date.now() + 4 * 60 * 60_000);
    const goingDurationMs = calculateTripDurationMs(
      275,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const returnDep = new Date(goingDep.getTime() + goingDurationMs + 60 * 60_000);

    const res = await apiRequest<{ trip: TripResponseView; returnTrip: TripResponseView }>(
      fx.baseUrl,
      'POST',
      '/api/trips/round-trip',
      {
        token,
        body: {
          routeId: fx.outboundRouteId,
          vehicleId: fx.vehicleId,
          plannedDeparture: goingDep.toISOString(),
          returnDeparture: returnDep.toISOString(),
          offeredSeats: 30,
          channel: 'Mobile',
        },
      },
    );

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);

    const { trip, returnTrip } = res.body.data;
    assert.equal(trip.routeId, fx.outboundRouteId);
    assert.equal(trip.stationId, fx.originStationId);
    assert.equal(trip.origin, `Addis-${fx.tag}`);
    assert.equal(trip.destination, `Hawassa-${fx.tag}`);
    assert.equal(trip.plannedDeparture, goingDep.toISOString());
    assert.equal(trip.offeredSeats, 30);
    assert.equal(trip.availableSeats, 30);
    assert.equal(trip.capacity, 44);
    assert.equal(trip.status, 'Announced');
    assert.deepEqual(trip.channelSync, ['Web', 'Mobile', 'USSD']);

    assert.equal(returnTrip.routeId, fx.returnRouteId);
    assert.equal(returnTrip.stationId, fx.destStationId);
    assert.equal(returnTrip.origin, `Hawassa-${fx.tag}`);
    assert.equal(returnTrip.destination, `Addis-${fx.tag}`);
    assert.equal(returnTrip.plannedDeparture, returnDep.toISOString());
    assert.equal(returnTrip.offeredSeats, 30);
    assert.equal(returnTrip.availableSeats, 30);
    assert.equal(returnTrip.capacity, 44);
    assert.equal(returnTrip.status, 'Announced');
    assert.deepEqual(returnTrip.channelSync, ['Web', 'Mobile', 'USSD']);

    const savedTrips = await db.orm.public.Trip.where({ driverId: fx.driverId }).all();
    assert.equal(savedTrips.length, 2);

    const goingAudit = await db.orm.public.AuditLog.where({
      entityId: trip.id,
      action: 'TRIP_ANNOUNCED',
    }).first();
    const returnAudit = await db.orm.public.AuditLog.where({
      entityId: returnTrip.id,
      action: 'TRIP_ANNOUNCED',
    }).first();

    assert.ok(goingAudit);
    assert.ok(returnAudit);

    const goingNew = goingAudit.newValue as Record<string, unknown>;
    const returnNew = returnAudit.newValue as Record<string, unknown>;
    assert.equal(goingNew['leg'], 'going');
    assert.equal(goingNew['pairedTripId'], returnTrip.id);
    assert.equal(goingNew['routeId'], fx.outboundRouteId);
    assert.equal(goingNew['stationId'], fx.originStationId);

    assert.equal(returnNew['leg'], 'return');
    assert.equal(returnNew['pairedTripId'], trip.id);
    assert.equal(returnNew['routeId'], fx.returnRouteId);
    assert.equal(returnNew['stationId'], fx.destStationId);
  });

  it('rejects missing returnDeparture and unknown body fields with 400 VALIDATION_ERROR', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(Date.now() + 4 * 60 * 60_000);

    const missingRes = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
      },
    });
    assert.equal(missingRes.status, 400);
    assert.equal(missingRes.body.error?.code, 'VALIDATION_ERROR');

    const extraFieldRes = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: new Date(goingDep.getTime() + 10 * 60 * 60_000).toISOString(),
        unexpectedField: true,
      },
    });
    assert.equal(extraFieldRes.status, 400);
    assert.equal(extraFieldRes.body.error?.code, 'VALIDATION_ERROR');

    const savedTrips = await db.orm.public.Trip.where({ driverId: fx.driverId }).all();
    assert.equal(savedTrips.length, 0);
  });

  it('rejects returnDeparture equal to plannedDeparture with 400 RETURN_TOO_EARLY and earliestReturn details', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(Date.now() + 4 * 60 * 60_000);
    const goingDurationMs = calculateTripDurationMs(
      275,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const expectedEarliest = new Date(goingDep.getTime() + goingDurationMs);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: goingDep.toISOString(),
      },
    });

    assert.equal(res.status, 400);
    assert.equal(res.body.error?.code, 'RETURN_TOO_EARLY');
    const details = res.body.error?.details as
      | { earliestReturn?: string; earliestReturnEat?: string }
      | undefined;
    assert.equal(details?.earliestReturn, expectedEarliest.toISOString());
    assert.equal(details?.earliestReturnEat, formatEthiopianDateTime(expectedEarliest));

    const savedTrips = await db.orm.public.Trip.where({ driverId: fx.driverId }).all();
    assert.equal(savedTrips.length, 0);
  });

  it('refuses return 1ms and 1 minute before arrival, and accepts return exactly at arrival', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(Date.now() + 4 * 60 * 60_000);
    const goingDurationMs = calculateTripDurationMs(
      275,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const earliestReturn = new Date(goingDep.getTime() + goingDurationMs);

    const oneMsEarly = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: new Date(earliestReturn.getTime() - 1).toISOString(),
      },
    });
    assert.equal(oneMsEarly.status, 400);
    assert.equal(oneMsEarly.body.error?.code, 'RETURN_TOO_EARLY');

    const oneMinEarly = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: new Date(earliestReturn.getTime() - 60_000).toISOString(),
      },
    });
    assert.equal(oneMinEarly.status, 400);
    assert.equal(oneMinEarly.body.error?.code, 'RETURN_TOO_EARLY');

    assert.equal(
      (await db.orm.public.Trip.where({ driverId: fx.driverId }).all()).length,
      0,
    );

    const exactRes = await apiRequest<{ trip: TripResponseView; returnTrip: TripResponseView }>(
      fx.baseUrl,
      'POST',
      '/api/trips/round-trip',
      {
        token,
        body: {
          routeId: fx.outboundRouteId,
          vehicleId: fx.vehicleId,
          plannedDeparture: goingDep.toISOString(),
          returnDeparture: earliestReturn.toISOString(),
        },
      },
    );
    assert.equal(exactRes.status, 201);
    assert.equal(exactRes.body.data.returnTrip.plannedDeparture, earliestReturn.toISOString());
    assert.equal(
      (await db.orm.public.Trip.where({ driverId: fx.driverId }).all()).length,
      2,
    );
  });

  it('accepts departures up to 60 days ahead and refuses later ones without saving', async () => {
    assert.ok(fx);
    const current = fx;
    const token = makeDriverToken(current.driverId, current.driverPhone, `Fita-${current.tag}`);
    const today = getEthiopianDate(new Date());
    const at = (days: number, hour: number) =>
      ethiopianDateHourToInstant(addDaysToEthiopianDate(today, days), hour).toISOString();
    const announce = (path: string, departures: Record<string, string>) =>
      apiRequest<unknown>(current.baseUrl, 'POST', path, {
        token,
        body: { routeId: current.outboundRouteId, vehicleId: current.vehicleId, ...departures },
      });
    const savedTrips = async () =>
      (await db.orm.public.Trip.where({ driverId: current.driverId }).all()).length;

    for (const res of [
      await announce('/api/trips', { plannedDeparture: at(61, 0) }),
      await announce('/api/trips/round-trip', {
        plannedDeparture: at(61, 0),
        returnDeparture: at(61, 20),
      }),
      await announce('/api/trips/round-trip', {
        plannedDeparture: at(1, 8),
        returnDeparture: at(62, 0),
      }),
    ]) {
      assert.equal(res.status, 400);
      assert.equal(res.body.error?.code, 'INVALID_DEPARTURE_TIME');
    }
    assert.equal(await savedTrips(), 0);

    assert.equal((await announce('/api/trips', { plannedDeparture: at(60, 23) })).status, 201);
    const pair = await announce('/api/trips/round-trip', {
      plannedDeparture: at(1, 8),
      returnDeparture: at(61, 23),
    });
    assert.equal(pair.status, 201);
    assert.equal(await savedTrips(), 3);
  });

  it('accepts a next-day return departure', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(Date.now() + 4 * 60 * 60_000);
    const nextDayReturn = new Date(goingDep.getTime() + 24 * 60 * 60_000);

    const res = await apiRequest<{ trip: TripResponseView; returnTrip: TripResponseView }>(
      fx.baseUrl,
      'POST',
      '/api/trips/round-trip',
      {
        token,
        body: {
          routeId: fx.outboundRouteId,
          vehicleId: fx.vehicleId,
          plannedDeparture: goingDep.toISOString(),
          returnDeparture: nextDayReturn.toISOString(),
        },
      },
    );

    assert.equal(res.status, 201);
    assert.equal(res.body.data.trip.plannedDeparture, goingDep.toISOString());
    assert.equal(res.body.data.returnTrip.plannedDeparture, nextDayReturn.toISOString());
  });

  it('returns 409 TRIP_OVERLAP and saves neither trip when return overlaps an existing trip', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const now = new Date();
    const goingDep = new Date(now.getTime() + 4 * 60 * 60_000);
    const goingDurationMs = calculateTripDurationMs(
      275,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const returnDep = new Date(goingDep.getTime() + goingDurationMs + 60 * 60_000);
    // Existing trip starts 1 hour after returnDep (clear of going leg, overlaps return leg)
    const blockingStart = new Date(returnDep.getTime() + 60 * 60_000);

    const existingTrip = await db.orm.public.Trip.create({
      routeId: fx.returnRouteId,
      stationId: fx.destStationId,
      driverId: fx.driverId,
      vehicleId: fx.vehicleId,
      plannedDeparture: blockingStart,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    extra.tripIds.push(existingTrip.id);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: returnDep.toISOString(),
      },
    });

    assert.equal(res.status, 409);
    assert.equal(res.body.error?.code, 'TRIP_OVERLAP');

    const driverTrips = await db.orm.public.Trip.where({ driverId: fx.driverId }).all();
    assert.equal(driverTrips.length, 1);
    assert.equal(driverTrips[0]?.id, existingTrip.id);

    const audits = await db.orm.public.AuditLog.where({
      actorId: fx.driverId,
      action: 'TRIP_ANNOUNCED',
    }).all();
    assert.equal(audits.length, 0);
  });

  it('refuses and saves neither when license or permit expires between going and return', async () => {
    assert.ok(fx);
    const now = new Date();
    const goingDep = new Date(now.getTime() + 2 * 60 * 60_000);
    const goingDurationMs = calculateTripDurationMs(
      275,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const returnDep = new Date(goingDep.getTime() + goingDurationMs + 60 * 60_000);
    // Midpoint is valid for goingDep (+2h) but expired before returnDep (+8.5h)
    const betweenExpiry = new Date(goingDep.getTime() + 60 * 60_000);
    const passHash = await bcrypt.hash('123456', 10);
    const tag = crypto.randomUUID().slice(0, 8);

    const shortLicDriver = await db.orm.public.Driver.create({
      name: `ShortLic-${tag}`,
      phone: uniquePhone('41'),
      passwordHash: passHash,
      preferredLang: 'EN',
      nationalId: `NID-SL-${tag}`,
      licenseNo: `LIC-SL-${tag}`,
      licenseExpiry: betweenExpiry,
      registeredByOperatorId: fx.operatorId,
      assignedRouteId: fx.outboundRouteId,
      updatedAt: now,
    });
    extra.driverIds.push(shortLicDriver.id);

    const shortLicVehicle = await db.orm.public.Vehicle.create({
      plateNo: `ET-SL-${tag}`,
      seatCapacity: 44,
      permitExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      driverId: shortLicDriver.id,
      updatedAt: now,
    });
    extra.vehicleIds.push(shortLicVehicle.id);

    const shortLicToken = makeDriverToken(
      shortLicDriver.id,
      shortLicDriver.phone,
      shortLicDriver.name,
    );

    const licRes = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token: shortLicToken,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: shortLicVehicle.id,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: returnDep.toISOString(),
      },
    });
    assert.equal(licRes.status, 403);
    assert.equal(licRes.body.error?.code, 'LICENSE_EXPIRES_BEFORE_DEPARTURE');
    assert.equal(
      (await db.orm.public.Trip.where({ driverId: shortLicDriver.id }).all()).length,
      0,
    );
    assert.equal(
      (await db.orm.public.AuditLog.where({ actorId: shortLicDriver.id }).all()).length,
      0,
    );

    const shortPermVehicle = await db.orm.public.Vehicle.create({
      plateNo: `ET-SP-${tag}`,
      seatCapacity: 44,
      permitExpiry: betweenExpiry,
      driverId: fx.driverId,
      updatedAt: now,
    });
    extra.vehicleIds.push(shortPermVehicle.id);

    const mainToken = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const permRes = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token: mainToken,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: shortPermVehicle.id,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: returnDep.toISOString(),
      },
    });
    assert.equal(permRes.status, 403);
    assert.equal(permRes.body.error?.code, 'PERMIT_EXPIRES_BEFORE_DEPARTURE');
    assert.equal(
      (await db.orm.public.Trip.where({ driverId: fx.driverId }).all()).length,
      0,
    );
  });

  it('returns 404 RETURN_ROUTE_NOT_FOUND when no active reverse route exists', async () => {
    assert.ok(fx);
    const now = new Date();
    const tag = crypto.randomUUID().slice(0, 8);

    const oneWayDest = await db.orm.public.Station.create({
      name: `OneWay-${tag}`,
      city: `OneWayCity-${tag}`,
      regionId: fx.regionId,
      isActive: true,
      updatedAt: now,
    });
    extra.stationIds.push(oneWayDest.id);

    const oneWayRoute = await db.orm.public.Route.create({
      originStationId: fx.originStationId,
      destinationStationId: oneWayDest.id,
      officialFare: '400.00',
      distanceKm: 150,
      isActive: true,
      updatedAt: now,
    });
    extra.routeIds.push(oneWayRoute.id);
    await registerOnRoute(fx.driverId, oneWayRoute.id);

    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(now.getTime() + 4 * 60 * 60_000);
    const returnDep = new Date(goingDep.getTime() + 10 * 60 * 60_000);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: oneWayRoute.id,
        vehicleId: fx.vehicleId,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: returnDep.toISOString(),
      },
    });

    assert.equal(res.status, 404);
    assert.equal(res.body.error?.code, 'RETURN_ROUTE_NOT_FOUND');
    assert.equal(
      (await db.orm.public.Trip.where({ driverId: fx.driverId }).all()).length,
      0,
    );
  });

  it("returns 404 VEHICLE_NOT_FOUND when using another driver's vehicle", async () => {
    assert.ok(fx);
    const now = new Date();
    const tag = crypto.randomUUID().slice(0, 8);
    const passHash = await bcrypt.hash('123456', 10);

    const otherDriver = await db.orm.public.Driver.create({
      name: `Other-${tag}`,
      phone: uniquePhone('51'),
      passwordHash: passHash,
      preferredLang: 'EN',
      nationalId: `NID-OTH-${tag}`,
      licenseNo: `LIC-OTH-${tag}`,
      licenseExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      registeredByOperatorId: fx.operatorId,
      updatedAt: now,
    });
    extra.driverIds.push(otherDriver.id);

    const otherVehicle = await db.orm.public.Vehicle.create({
      plateNo: `ET-OTH-${tag}`,
      seatCapacity: 44,
      permitExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      driverId: otherDriver.id,
      updatedAt: now,
    });
    extra.vehicleIds.push(otherVehicle.id);

    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(now.getTime() + 4 * 60 * 60_000);
    const returnDep = new Date(goingDep.getTime() + 12 * 60 * 60_000);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/trips/round-trip', {
      token,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: otherVehicle.id,
        plannedDeparture: goingDep.toISOString(),
        returnDeparture: returnDep.toISOString(),
      },
    });

    assert.equal(res.status, 404);
    assert.equal(res.body.error?.code, 'VEHICLE_NOT_FOUND');
    assert.equal(
      (await db.orm.public.Trip.where({ driverId: fx.driverId }).all()).length,
      0,
    );
  });

  it('allows only one pair to be saved when two equal round-trip requests arrive concurrently', async () => {
    assert.ok(fx);
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);
    const goingDep = new Date(Date.now() + 8 * 60 * 60_000);
    const goingDurationMs = calculateTripDurationMs(
      275,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const returnDep = new Date(goingDep.getTime() + goingDurationMs + 60 * 60_000);

    const sendRoundTrip = () =>
      apiRequest<{ trip: TripResponseView; returnTrip: TripResponseView }>(
        fx!.baseUrl,
        'POST',
        '/api/trips/round-trip',
        {
          token,
          body: {
            routeId: fx!.outboundRouteId,
            vehicleId: fx!.vehicleId,
            plannedDeparture: goingDep.toISOString(),
            returnDeparture: returnDep.toISOString(),
          },
        },
      );

    const [r1, r2] = await Promise.all([sendRoundTrip(), sendRoundTrip()]);
    const sorted = [r1, r2].sort((a, b) => a.status - b.status);

    assert.equal(sorted[0]?.status, 201);
    assert.equal(sorted[1]?.status, 409);
    assert.equal(sorted[1]?.body.error?.code, 'TRIP_OVERLAP');

    const savedTrips = await db.orm.public.Trip.where({ driverId: fx.driverId }).all();
    assert.equal(savedTrips.length, 2);

    const audits = await db.orm.public.AuditLog.where({
      actorId: fx.driverId,
      action: 'TRIP_ANNOUNCED',
    }).all();
    assert.equal(audits.length, 2);
  });

  it('includes estimatedDurationMinutes rounded up to a minute on corridor demand', async () => {
    assert.ok(fx);
    const now = new Date();
    const token = makeDriverToken(fx.driverId, fx.driverPhone, `Fita-${fx.tag}`);

    const demandRes = await apiRequest<{
      corridors: Array<{ corridorKey: string; estimatedDurationMinutes: number }>;
      selectedCorridor: { corridorKey: string; estimatedDurationMinutes: number } | null;
    }>(fx.baseUrl, 'GET', `/api/drivers/demand?routeId=${fx.outboundRouteId}`, { token });

    assert.equal(demandRes.status, 200);
    const expectedMinutes = Math.ceil(
      calculateTripDurationMs(
        275,
        env.TRIP_AVERAGE_SPEED_KMH,
        env.TRIP_DEFAULT_DURATION_MINUTES,
      ) / 60_000,
    );
    assert.equal(demandRes.body.data.selectedCorridor?.estimatedDurationMinutes, expectedMinutes);
    assert.equal(demandRes.body.data.corridors[0]?.estimatedDurationMinutes, expectedMinutes);

    // Also verify fractional minutes round UP (e.g., 1 km at 50 km/h = 1.2 min -> 2 min)
    const tag = crypto.randomUUID().slice(0, 8);
    const shortDest = await db.orm.public.Station.create({
      name: `Short-${tag}`,
      city: `ShortCity-${tag}`,
      regionId: fx.regionId,
      isActive: true,
      updatedAt: now,
    });
    extra.stationIds.push(shortDest.id);

    const shortRoute = await db.orm.public.Route.create({
      originStationId: fx.originStationId,
      destinationStationId: shortDest.id,
      officialFare: '50.00',
      distanceKm: 1,
      isActive: true,
      updatedAt: now,
    });
    extra.routeIds.push(shortRoute.id);
    await registerOnRoute(fx.driverId, shortRoute.id);

    const shortDemandRes = await apiRequest<{
      selectedCorridor: { estimatedDurationMinutes: number } | null;
    }>(fx.baseUrl, 'GET', `/api/drivers/demand?routeId=${shortRoute.id}`, { token });

    assert.equal(shortDemandRes.status, 200);
    const expectedShortMinutes = Math.ceil(
      calculateTripDurationMs(
        1,
        env.TRIP_AVERAGE_SPEED_KMH,
        env.TRIP_DEFAULT_DURATION_MINUTES,
      ) / 60_000,
    );
    assert.equal(
      shortDemandRes.body.data.selectedCorridor?.estimatedDurationMinutes,
      expectedShortMinutes,
    );
  });
});
