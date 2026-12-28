process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import {
  clearRecentSimulatedSms,
  getRecentSimulatedSms,
} from '../../src/adapters/ussdSms.adapter.js';
import { app } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import type { Models } from '../../src/generated/prisma/contract.d.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import { formatShortDateTimeEat } from '../../src/adapters/ussdTexts.js';
import { formatEthiopianDateTime } from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';

interface TestFixtureIds {
  regionIds: string[];
  stationIds: string[];
  routeIds: string[];
  developerIds: string[];
  federalManagerIds: string[];
  regionalManagerIds: string[];
  stationManagerIds: string[];
  operatorIds: string[];
  driverIds: string[];
  vehicleIds: string[];
  passengerIds: string[];
  tripIds: string[];
  reservationIds: string[];
  paymentIds: string[];
}

function makeEmptyIds(): TestFixtureIds {
  return {
    regionIds: [],
    stationIds: [],
    routeIds: [],
    developerIds: [],
    federalManagerIds: [],
    regionalManagerIds: [],
    stationManagerIds: [],
    operatorIds: [],
    driverIds: [],
    vehicleIds: [],
    passengerIds: [],
    tripIds: [],
    reservationIds: [],
    paymentIds: [],
  };
}

let phoneSeq = 0;
const phoneBase = Math.floor(Math.random() * 800_000 + 100_000);
function nextPhone(): string {
  phoneSeq += 1;
  return `+2517${phoneBase}${String(phoneSeq).padStart(2, '0')}`;
}

function uid(): string {
  return crypto.randomUUID().slice(0, 8);
}

async function cleanupFixtures(ids: TestFixtureIds): Promise<void> {
  const driverTrips =
    ids.driverIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.driverId.in(ids.driverIds)).all()
      : [];
  const vehicleTrips =
    ids.vehicleIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.vehicleId.in(ids.vehicleIds)).all()
      : [];
  const routeTrips =
    ids.routeIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.routeId.in(ids.routeIds)).all()
      : [];

  const allTripIds = Array.from(
    new Set([
      ...ids.tripIds,
      ...driverTrips.map((t) => t.id),
      ...vehicleTrips.map((t) => t.id),
      ...routeTrips.map((t) => t.id),
    ]),
  );

  const dynamicReservations =
    allTripIds.length > 0
      ? await db.orm.public.Reservation.where((r) => r.tripId.in(allTripIds)).all()
      : [];
  const allReservationIds = Array.from(
    new Set([...ids.reservationIds, ...dynamicReservations.map((r) => r.id)]),
  );

  const auditEntities = [
    ...ids.driverIds,
    ...ids.passengerIds,
    ...allTripIds,
    ...allReservationIds,
    ...ids.paymentIds,
  ];
  const actorIds = [...ids.driverIds, ...ids.passengerIds, ...ids.operatorIds];

  if (auditEntities.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.entityId.in(auditEntities)).deleteAll();
  }
  if (actorIds.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.actorId.in(actorIds)).deleteAll();
  }
  if (allReservationIds.length > 0) {
    await db.orm.public.Payment.where((p) => p.reservationId.in(allReservationIds)).deleteAll();
    await db.orm.public.Reservation.where((r) => r.id.in(allReservationIds)).deleteAll();
  }
  if (ids.operatorIds.length > 0) {
    await db.orm.public.Payment.where((p) =>
      p.collectedByOperatorId.in(ids.operatorIds),
    ).deleteAll();
  }
  if (allTripIds.length > 0) {
    await db.orm.public.Approval.where((a) => a.tripId.in(allTripIds)).deleteAll();
    await db.orm.public.DriverSettlement.where((s) => s.tripId.in(allTripIds)).deleteAll();
    await db.orm.public.Trip.where((t) => t.id.in(allTripIds)).deleteAll();
  }
  if (ids.routeIds.length > 0) {
    await db.orm.public.TripRequest.where((r) => r.routeId.in(ids.routeIds)).deleteAll();
  }
  if (ids.vehicleIds.length > 0) {
    await db.orm.public.Vehicle.where((v) => v.id.in(ids.vehicleIds)).deleteAll();
  }
  if (ids.driverIds.length > 0) {
    await db.orm.public.Driver.where((d) => d.id.in(ids.driverIds)).deleteAll();
  }
  if (ids.passengerIds.length > 0) {
    await db.orm.public.Passenger.where((p) => p.id.in(ids.passengerIds)).deleteAll();
  }
  if (ids.routeIds.length > 0) {
    await db.orm.public.Route.where((r) => r.id.in(ids.routeIds)).deleteAll();
  }
  if (ids.operatorIds.length > 0) {
    await db.orm.public.StationOperator.where((o) => o.id.in(ids.operatorIds)).deleteAll();
  }
  if (ids.stationManagerIds.length > 0) {
    await db.orm.public.StationManager.where((m) => m.id.in(ids.stationManagerIds)).deleteAll();
  }
  if (ids.regionalManagerIds.length > 0) {
    await db.orm.public.RegionalManager.where((m) => m.id.in(ids.regionalManagerIds)).deleteAll();
  }
  if (ids.federalManagerIds.length > 0) {
    await db.orm.public.FederalManager.where((m) => m.id.in(ids.federalManagerIds)).deleteAll();
  }
  if (ids.developerIds.length > 0) {
    await db.orm.public.Developer.where((d) => d.id.in(ids.developerIds)).deleteAll();
  }
  if (ids.stationIds.length > 0) {
    await db.orm.public.Station.where((s) => s.id.in(ids.stationIds)).deleteAll();
  }
  if (ids.regionIds.length > 0) {
    await db.orm.public.Region.where((r) => r.id.in(ids.regionIds)).deleteAll();
  }
}

async function createBaseEnv(ids: TestFixtureIds) {
  const tag = uid();
  const now = new Date();
  const pinHash = await bcrypt.hash('123456', 10);

  const region = await db.orm.public.Region.create({
    name: `TestRegion-${tag}`,
    code: `TR-${tag}`,
    updatedAt: now,
  });
  ids.regionIds.push(region.id);

  const originStation = await db.orm.public.Station.create({
    name: `Origin-${tag}`,
    city: 'Addis Ababa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const destStation = await db.orm.public.Station.create({
    name: `Dest-${tag}`,
    city: 'Adama',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  ids.stationIds.push(originStation.id, destStation.id);

  // 100 km -> 2 hours at 50 km/h
  const route100km = await db.orm.public.Route.create({
    originStationId: originStation.id,
    destinationStationId: destStation.id,
    officialFare: '220.00',
    distanceKm: 100,
    isActive: true,
    updatedAt: now,
  });
  // null distance -> default 240 minutes (4 hours)
  const routeNoDistance = await db.orm.public.Route.create({
    originStationId: destStation.id,
    destinationStationId: originStation.id,
    officialFare: '220.00',
    distanceKm: null,
    isActive: true,
    updatedAt: now,
  });
  ids.routeIds.push(route100km.id, routeNoDistance.id);

  const dev = await db.orm.public.Developer.create({
    name: `Dev ${tag}`,
    phone: nextPhone(),
    email: `dev-${tag}@safar.test`,
    passwordHash: pinHash,
    updatedAt: now,
  });
  ids.developerIds.push(dev.id);

  const fed = await db.orm.public.FederalManager.create({
    name: `Fed ${tag}`,
    phone: nextPhone(),
    email: `fed-${tag}@safar.test`,
    passwordHash: pinHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  ids.federalManagerIds.push(fed.id);

  const reg = await db.orm.public.RegionalManager.create({
    name: `Reg ${tag}`,
    phone: nextPhone(),
    email: `reg-${tag}@safar.test`,
    passwordHash: pinHash,
    regionId: region.id,
    registeredByFedId: fed.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  ids.regionalManagerIds.push(reg.id);

  const stnMgr = await db.orm.public.StationManager.create({
    name: `StnMgr ${tag}`,
    phone: nextPhone(),
    email: `stnmgr-${tag}@safar.test`,
    passwordHash: pinHash,
    stationId: originStation.id,
    registeredByRegionalId: reg.id,
    updatedAt: now,
  });
  ids.stationManagerIds.push(stnMgr.id);

  const operator = await db.orm.public.StationOperator.create({
    name: `Op ${tag}`,
    phone: nextPhone(),
    email: `op-${tag}@safar.test`,
    passwordHash: pinHash,
    assignedStationId: originStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });
  ids.operatorIds.push(operator.id);

  return {
    tag,
    pinHash,
    originStation,
    destStation,
    route100km,
    routeNoDistance,
    operator,
  };
}

async function createDriverAndVehicle(
  ids: TestFixtureIds,
  operatorId: string,
  pinHash: string,
  opts?: {
    licenseExpiry?: Date;
    permitExpiry?: Date;
    isActive?: boolean;
  },
) {
  const tag = uid();
  const now = new Date();
  const defaultFuture = new Date(now.getTime() + 30 * 24 * 60 * 60_000);

  const driver = await db.orm.public.Driver.create({
    name: `Driver ${tag}`,
    phone: nextPhone(),
    passwordHash: pinHash,
    preferredLang: 'EN',
    isActive: opts?.isActive ?? true,
    nationalId: `NID-${tag}`,
    licenseNo: `LIC-${tag}`,
    licenseExpiry: opts?.licenseExpiry ?? defaultFuture,
    registeredByOperatorId: operatorId,
    // The newest environment's route pair.
    assignedRouteId: ids.routeIds.at(-2) ?? null,
    updatedAt: now,
  });
  ids.driverIds.push(driver.id);

  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: `ET-${tag}`,
    seatCapacity: 44,
    permitExpiry: opts?.permitExpiry ?? defaultFuture,
    driverId: driver.id,
    updatedAt: now,
  });
  ids.vehicleIds.push(vehicle.id);

  const token = signAccessToken({
    sub: driver.id,
    role: 'DRIVER',
    phone: driver.phone,
    preferredLang: driver.preferredLang,
    name: driver.name,
  });

  return { driver, vehicle, token };
}

async function createPassenger(
  ids: TestFixtureIds,
  lang: 'EN' | 'AM' | 'AO',
  name: string,
) {
  const now = new Date();
  const hash = await bcrypt.hash('pass123', 10);
  const passenger = await db.orm.public.Passenger.create({
    name,
    phone: nextPhone(),
    passwordHash: hash,
    preferredLang: lang,
    isActive: true,
    updatedAt: now,
  });
  ids.passengerIds.push(passenger.id);
  return passenger;
}

describe('Trip rules integration (compliance, document dates, overlap, delays)', () => {
  let baseUrl = '';
  let server: ReturnType<typeof app.listen>;
  let ids: TestFixtureIds = makeEmptyIds();
  let ussdHeaders: Record<string, string> = {};

  before(async () => {
    assert.ok(env.USSD_GATEWAY_SECRET, 'USSD_GATEWAY_SECRET must be set for tests');
    ussdHeaders = { 'X-USSD-Gateway-Secret': env.USSD_GATEWAY_SECRET };
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(() => {
    ids = makeEmptyIds();
    resetLoginRateLimit();
    clearRecentSimulatedSms();
  });

  afterEach(async () => {
    clearRecentSimulatedSms();
    resetLoginRateLimit();
    await cleanupFixtures(ids);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  it('allows announcing after a rejected and then cancelled trip via API and USSD while keeping latestApproval on vehicles', async () => {
    const envCtx = await createBaseEnv(ids);
    const { driver, vehicle, token } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const now = new Date();

    const rejectedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(now.getTime() + 60 * 60_000),
      status: 'Rejected',
      isFlagged: true,
      updatedAt: now,
    });
    ids.tripIds.push(rejectedTrip.id);

    await db.orm.public.Approval.create({
      tripId: rejectedTrip.id,
      operatorId: envCtx.operator.id,
      approvalCode: `APR-${uid()}`,
      capabilityPassed: false,
      decision: 'Rejected',
      reason: 'Brake inspection failed',
      decidedAt: now,
    });

    // Cancel the rejected trip
    const cancelRes = await fetch(`${baseUrl}/api/trips/${rejectedTrip.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Cancelled',
        reason: 'Fixed brakes, cancelling old trip',
      }),
    });
    assert.equal(cancelRes.status, 200);

    // /api/drivers/me still shows FLAGGED + latestApproval on vehicle, but driver can announce
    const meRes = await fetch(`${baseUrl}/api/drivers/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as {
      data: {
        compliance: { hasValidVehicle: boolean; canAnnounceTrip: boolean; aprStatus: string };
        vehicles: Array<{
          id: string;
          isPermitValid: boolean;
          complianceStatus: string;
          latestApproval: { decision: string; capabilityPassed: boolean } | null;
        }>;
      };
    };
    assert.equal(meBody.data.compliance.hasValidVehicle, true);
    assert.equal(meBody.data.compliance.canAnnounceTrip, true);
    assert.equal(meBody.data.compliance.aprStatus, 'APR_READY');
    assert.equal(meBody.data.vehicles[0]?.isPermitValid, true);
    assert.equal(meBody.data.vehicles[0]?.complianceStatus, 'FLAGGED');
    assert.equal(meBody.data.vehicles[0]?.latestApproval?.decision, 'Rejected');

    // Also verify message when permit is expired does not mention APR
    const expiredPermitCtx = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
      { permitExpiry: new Date(now.getTime() - 60_000) },
    );
    const expiredMeRes = await fetch(`${baseUrl}/api/drivers/me`, {
      headers: { authorization: `Bearer ${expiredPermitCtx.token}` },
    });
    assert.equal(expiredMeRes.status, 200);
    const expiredMeBody = (await expiredMeRes.json()) as {
      data: {
        compliance: {
          hasValidVehicle: boolean;
          complianceErrors: Array<{ code: string; message: string }>;
        };
      };
    };
    assert.equal(expiredMeBody.data.compliance.hasValidVehicle, false);
    const vehErr = expiredMeBody.data.compliance.complianceErrors.find(
      (e) => e.code === 'VEHICLE_COMPLIANCE_BLOCKED',
    );
    assert.ok(vehErr);
    assert.equal(vehErr.message.includes('APR'), false);

    // Announce a new trip via app route on the same vehicle
    const announceRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(now.getTime() + 2 * 60 * 60_000).toISOString(),
        channel: 'Mobile',
      }),
    });
    assert.equal(announceRes.status, 201);

    // Also announce via USSD (tomorrow 08:00 EAT, non-overlapping) with the same flagged-history vehicle
    const ussdRes = await fetch(`${baseUrl}/api/ussd/session`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...ussdHeaders,
      },
      body: JSON.stringify({
        sessionId: `ussd-apr-${uid()}`,
        phoneNumber: driver.phone,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      }),
    });
    assert.equal(ussdRes.status, 200);
    const ussdBody = (await ussdRes.json()) as { data: { type: string; response: string } };
    assert.equal(ussdBody.data.type, 'END');
    assert.ok(ussdBody.data.response.includes('Trip announced'));
  });

  it('rejects announcements when license or permit expires before departure and selects valid USSD vehicle at departure', async () => {
    const envCtx = await createBaseEnv(ids);
    const now = new Date();

    // License valid now (+2h), expires before +4h departure
    const shortLicense = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
      {
        licenseExpiry: new Date(now.getTime() + 2 * 60 * 60_000),
        permitExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      },
    );

    const licBeforeDep = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${shortLicense.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: shortLicense.vehicle.id,
        plannedDeparture: new Date(now.getTime() + 4 * 60 * 60_000).toISOString(),
      }),
    });
    assert.equal(licBeforeDep.status, 403);
    assert.equal(
      ((await licBeforeDep.json()) as { error: { code: string } }).error.code,
      'LICENSE_EXPIRES_BEFORE_DEPARTURE',
    );

    // Already expired license still returns LICENSE_EXPIRED
    const expiredLic = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
      { licenseExpiry: new Date(now.getTime() - 60_000) },
    );
    const licExpiredRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${expiredLic.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: expiredLic.vehicle.id,
        plannedDeparture: new Date(now.getTime() + 60 * 60_000).toISOString(),
      }),
    });
    assert.equal(licExpiredRes.status, 403);
    assert.equal(
      ((await licExpiredRes.json()) as { error: { code: string } }).error.code,
      'LICENSE_EXPIRED',
    );

    // Driver with two vehicles: vehicle1 permit expires in +2h, vehicle2 permit valid +30d
    const multiVeh = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
      { permitExpiry: new Date(now.getTime() + 2 * 60 * 60_000) },
    );
    const vehicle2 = await db.orm.public.Vehicle.create({
      plateNo: `ET-V2-${uid()}`,
      seatCapacity: 44,
      permitExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      driverId: multiVeh.driver.id,
      updatedAt: now,
    });
    ids.vehicleIds.push(vehicle2.id);

    const expiredVehicle = await db.orm.public.Vehicle.create({
      plateNo: `ET-V3-${uid()}`,
      seatCapacity: 44,
      permitExpiry: new Date(now.getTime() - 60_000),
      driverId: multiVeh.driver.id,
      updatedAt: now,
    });
    ids.vehicleIds.push(expiredVehicle.id);

    // Expired permit returns PERMIT_EXPIRED
    const permExpiredRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${multiVeh.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: expiredVehicle.id,
        plannedDeparture: new Date(now.getTime() + 4 * 60 * 60_000).toISOString(),
      }),
    });
    assert.equal(permExpiredRes.status, 403);
    assert.equal(
      ((await permExpiredRes.json()) as { error: { code: string } }).error.code,
      'PERMIT_EXPIRED',
    );

    // Permit valid now (+2h) but expires before +4h departure returns PERMIT_EXPIRES_BEFORE_DEPARTURE
    const permBeforeDepRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${multiVeh.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: multiVeh.vehicle.id,
        plannedDeparture: new Date(now.getTime() + 4 * 60 * 60_000).toISOString(),
      }),
    });
    assert.equal(permBeforeDepRes.status, 403);
    assert.equal(
      ((await permBeforeDepRes.json()) as { error: { code: string } }).error.code,
      'PERMIT_EXPIRES_BEFORE_DEPARTURE',
    );

    // USSD tomorrow 08:00 picks vehicle2 (whose permit is valid then) instead of vehicle1 (+2h)
    const ussdRes = await fetch(`${baseUrl}/api/ussd/session`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...ussdHeaders,
      },
      body: JSON.stringify({
        sessionId: `ussd-perm-${uid()}`,
        phoneNumber: multiVeh.driver.phone,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      }),
    });
    assert.equal(ussdRes.status, 200);
    const ussdBody = (await ussdRes.json()) as { data: { type: string; response: string } };
    assert.equal(ussdBody.data.type, 'END');
    assert.ok(ussdBody.data.response.includes(vehicle2.plateNo));
  });

  it('enforces driver and vehicle overlap, exact end boundary, ignored statuses, and delay extending into another trip', async () => {
    const envCtx = await createBaseEnv(ids);
    const now = new Date();
    const d1 = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const d1SecondVehicle = await db.orm.public.Vehicle.create({
      plateNo: `ET-D1B-${uid()}`,
      seatCapacity: 44,
      permitExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      driverId: d1.driver.id,
      updatedAt: now,
    });
    ids.vehicleIds.push(d1SecondVehicle.id);

    const t0 = new Date(now.getTime() + 10 * 60 * 60_000); // +10h
    const t0End = new Date(t0.getTime() + 2 * 60 * 60_000); // +12h (100km / 50 = 2h)

    // Trip 1 on d1.vehicle at T0..T0+2h
    const trip1Res = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: d1.vehicle.id,
        plannedDeparture: t0.toISOString(),
      }),
    });
    assert.equal(trip1Res.status, 201);
    const trip1Id = ((await trip1Res.json()) as { data: { trip: { id: string } } }).data.trip.id;

    // Driver overlap using a DIFFERENT vehicle
    const driverOverlapRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: d1SecondVehicle.id,
        plannedDeparture: new Date(t0.getTime() + 60 * 60_000).toISOString(),
      }),
    });
    assert.equal(driverOverlapRes.status, 409);
    const overlapBody = (await driverOverlapRes.json()) as {
      error: { code: string; message: string };
    };
    assert.equal(overlapBody.error.code, 'TRIP_OVERLAP');
    assert.ok(overlapBody.error.message.includes('Addis Ababa -> Adama'));
    assert.ok(overlapBody.error.message.includes(formatEthiopianDateTime(t0)));

    // Exact boundary: starting at T0+2h (when Trip 1 ends) is allowed
    const boundaryAfterRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: d1.vehicle.id,
        plannedDeparture: t0End.toISOString(),
      }),
    });
    assert.equal(boundaryAfterRes.status, 201);
    const tripAfterId = ((await boundaryAfterRes.json()) as { data: { trip: { id: string } } }).data
      .trip.id;

    // Exact boundary before Trip 1 using routeNoDistance (4h default): T0 - 4h ends at T0
    const t0Minus4h = new Date(t0.getTime() - 4 * 60 * 60_000);
    const boundaryBeforeRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.routeNoDistance.id,
        vehicleId: d1.vehicle.id,
        plannedDeparture: t0Minus4h.toISOString(),
      }),
    });
    assert.equal(boundaryBeforeRes.status, 201);
    const tripBeforeId = ((await boundaryBeforeRes.json()) as { data: { trip: { id: string } } })
      .data.trip.id;

    // Delay Trip 1 by +30m -> Trip 1 becomes [T0+30m, T0+2h30m), which now extends into tripAfterId?
    // Test extending a delayed trip into a NEW announcement:
    // Cancel tripAfterId so T0+2h is free, delay trip1 by +60m (now [T0+1h, T0+3h)), then try announcing at T0+2h
    await fetch(`${baseUrl}/api/trips/${tripAfterId}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ status: 'Cancelled', reason: 'Freeing slot for delay test' }),
    });
    // Also cancel tripBeforeId so we test Cancelled ignored
    await fetch(`${baseUrl}/api/trips/${tripBeforeId}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ status: 'Cancelled', reason: 'Cancelled trip ignored' }),
    });

    const delayRes = await fetch(`${baseUrl}/api/trips/${trip1Id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        delayMinutes: 60,
        reason: 'Extended delay',
      }),
    });
    assert.equal(delayRes.status, 200);

    // Announcing at T0+2h now overlaps Trip 1's delayed interval [T0+1h, T0+3h)
    const delayedOverlapRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: d1.vehicle.id,
        plannedDeparture: t0End.toISOString(),
      }),
    });
    assert.equal(delayedOverlapRes.status, 409);
    assert.equal(
      ((await delayedOverlapRes.json()) as { error: { code: string } }).error.code,
      'TRIP_OVERLAP',
    );

    // Announcing at T0-4h (where Cancelled tripBeforeId used to be) succeeds because Cancelled is ignored
    const afterCancelledRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.routeNoDistance.id,
        vehicleId: d1.vehicle.id,
        plannedDeparture: t0Minus4h.toISOString(),
      }),
    });
    assert.equal(afterCancelledRes.status, 201);

    // Rejected trip is ignored for overlap
    const rejectedSlot = new Date(now.getTime() + 40 * 60 * 60_000);
    const rejectedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: d1.driver.id,
      vehicleId: d1.vehicle.id,
      plannedDeparture: rejectedSlot,
      status: 'Rejected',
      isFlagged: true,
      updatedAt: now,
    });
    ids.tripIds.push(rejectedTrip.id);

    const onRejectedSlotRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d1.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: d1.vehicle.id,
        plannedDeparture: rejectedSlot.toISOString(),
      }),
    });
    assert.equal(onRejectedSlotRes.status, 201);

    // Vehicle overlap: if a vehicle has an active trip with another driver, announcing with that vehicle overlaps
    const d2 = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const sharedVehSlot = new Date(now.getTime() + 60 * 60 * 60_000);
    const otherDriverTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: d1.driver.id,
      vehicleId: d2.vehicle.id,
      plannedDeparture: sharedVehSlot,
      status: 'Departed',
      isFlagged: false,
      updatedAt: now,
    });
    ids.tripIds.push(otherDriverTrip.id);

    const vehOverlapRes = await fetch(`${baseUrl}/api/trips`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${d2.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        routeId: envCtx.route100km.id,
        vehicleId: d2.vehicle.id,
        plannedDeparture: new Date(sharedVehSlot.getTime() + 30 * 60_000).toISOString(),
      }),
    });
    assert.equal(vehOverlapRes.status, 409);
    assert.equal(
      ((await vehOverlapRes.json()) as { error: { code: string } }).error.code,
      'TRIP_OVERLAP',
    );

    // Boarding and Approved block overlap, while Arrived is ignored
    for (const [offsetH, status, expectedStatus] of [
      [80, 'Boarding', 409],
      [90, 'Approved', 409],
      [100, 'Arrived', 201],
    ] as const) {
      const slot = new Date(now.getTime() + offsetH * 60 * 60_000);
      const existing = await db.orm.public.Trip.create({
        routeId: envCtx.route100km.id,
        stationId: envCtx.originStation.id,
        driverId: d2.driver.id,
        vehicleId: d2.vehicle.id,
        plannedDeparture: slot,
        status,
        isFlagged: false,
        updatedAt: now,
      });
      ids.tripIds.push(existing.id);

      const res = await fetch(`${baseUrl}/api/trips`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${d2.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          routeId: envCtx.route100km.id,
          vehicleId: d2.vehicle.id,
          plannedDeparture: slot.toISOString(),
        }),
      });
      assert.equal(res.status, expectedStatus, `Expected ${expectedStatus} against ${status} trip`);
    }
  });

  it('allows only one of two simultaneous overlapping announcements to succeed', async () => {
    const envCtx = await createBaseEnv(ids);
    const { driver, vehicle, token } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const baseTime = new Date(Date.now() + 15 * 60 * 60_000);

    const sendAnnounce = (offsetMin: number) =>
      fetch(`${baseUrl}/api/trips`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          routeId: envCtx.route100km.id,
          vehicleId: vehicle.id,
          plannedDeparture: new Date(baseTime.getTime() + offsetMin * 60_000).toISOString(),
        }),
      });

    const [r1, r2] = await Promise.all([sendAnnounce(0), sendAnnounce(30)]);
    const sorted = [r1, r2].sort((a, b) => a.status - b.status);
    assert.equal(sorted[0]?.status, 201);
    assert.equal(sorted[1]?.status, 409);

    const errBody = (await sorted[1]?.json()) as { error: { code: string } };
    assert.equal(errBody.error.code, 'TRIP_OVERLAP');

    const dbTrips = await db.orm.public.Trip.where({ driverId: driver.id }).all();
    assert.equal(dbTrips.length, 1);
  });

  it('enforces allowed and refused delay states and keeps approval intact', async () => {
    const envCtx = await createBaseEnv(ids);
    const { driver, vehicle, token } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const now = new Date();

    const makeTrip = async (
      status: Models.public_Trip['status'],
      offsetHours: number,
    ) => {
      const t = await db.orm.public.Trip.create({
        routeId: envCtx.route100km.id,
        stationId: envCtx.originStation.id,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(now.getTime() + offsetHours * 60 * 60_000),
        status,
        isFlagged: false,
        updatedAt: now,
      });
      ids.tripIds.push(t.id);
      return t;
    };

    const allowedExpectations: Array<{
      initial: Models.public_Trip['status'];
      expected: Models.public_Trip['status'];
      offset: number;
    }> = [
      { initial: 'Announced', expected: 'Delayed', offset: 10 },
      { initial: 'Boarding', expected: 'Delayed', offset: 20 },
      { initial: 'Approved', expected: 'Approved', offset: 30 },
      { initial: 'Delayed', expected: 'Delayed', offset: 40 },
    ];

    let keptApprovalId = '';
    let approvedTripId = '';
    const decidedAt = new Date(now.getTime() - 5 * 60_000);

    for (const entry of allowedExpectations) {
      const trip = await makeTrip(entry.initial, entry.offset);
      if (entry.initial === 'Approved') {
        approvedTripId = trip.id;
        const approval = await db.orm.public.Approval.create({
          tripId: trip.id,
          operatorId: envCtx.operator.id,
          approvalCode: `APR-KEEP-${uid()}`,
          capabilityPassed: true,
          decision: 'Approved',
          reason: 'All checks passed',
          decidedAt,
        });
        keptApprovalId = approval.id;
      }

      const res = await fetch(`${baseUrl}/api/trips/${trip.id}/status`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          status: 'Delayed',
          delayMinutes: 15,
          reason: `Delay from ${entry.initial}`,
        }),
      });
      assert.equal(res.status, 200, `Expected 200 delaying ${entry.initial}`);
      const body = (await res.json()) as {
        data: { status: string; delayOrCancelNote: string };
      };
      assert.equal(body.data.status, entry.expected);
      assert.ok(body.data.delayOrCancelNote.includes(`Delay from ${entry.initial}`));
    }

    // Approval record on Approved trip is completely unchanged
    const dbApproval = await db.orm.public.Approval.where({ id: keptApprovalId }).first();
    assert.ok(dbApproval);
    assert.equal(dbApproval.tripId, approvedTripId);
    assert.equal(dbApproval.decision, 'Approved');
    assert.equal(dbApproval.capabilityPassed, true);
    assert.equal(dbApproval.reason, 'All checks passed');
    assert.equal(dbApproval.decidedAt.getTime(), decidedAt.getTime());

    const refusedStatuses: Models.public_Trip['status'][] = [
      'Rejected',
      'Departed',
      'Arrived',
      'Cancelled',
    ];
    for (let i = 0; i < refusedStatuses.length; i += 1) {
      const status = refusedStatuses[i];
      assert.ok(status);
      const trip = await makeTrip(status, 50 + i * 5);
      const res = await fetch(`${baseUrl}/api/trips/${trip.id}/status`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          status: 'Delayed',
          delayMinutes: 15,
          reason: 'Should fail',
        }),
      });
      assert.equal(res.status, 409, `Expected 409 delaying ${status}`);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, 'INVALID_TRIP_STATE');
    }
  });

  it('accumulates 30 + 30 to 60 and reflects totals in audit, list, manifest, and EN/AM/AO SMS', async () => {
    const envCtx = await createBaseEnv(ids);
    const { driver, vehicle, token } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const now = new Date();
    const plannedDep = new Date(now.getTime() + 4 * 60 * 60_000);

    const delayedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: plannedDep,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    const undelayedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(plannedDep.getTime() + 10 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    ids.tripIds.push(delayedTrip.id, undelayedTrip.id);

    const paxEn = await createPassenger(ids, 'EN', 'Pax EN');
    const paxAm = await createPassenger(ids, 'AM', 'Pax AM');
    const paxAo = await createPassenger(ids, 'AO', 'Pax AO');

    for (const [idx, pax] of [paxEn, paxAm, paxAo].entries()) {
      const res = await db.orm.public.Reservation.create({
        tripId: delayedTrip.id,
        passengerId: pax.id,
        seatNo: idx + 1,
        bookingCode: `BK-${uid()}`,
        channel: 'Mobile',
        status: 'Confirmed',
        updatedAt: now,
      });
      ids.reservationIds.push(res.id);
    }

    const firstDelay = await fetch(`${baseUrl}/api/trips/${delayedTrip.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        delayMinutes: 30,
        reason: 'Heavy traffic',
      }),
    });
    assert.equal(firstDelay.status, 200);
    const firstBody = (await firstDelay.json()) as {
      data: { totalDelayMinutes: number; estimatedDeparture: string | null };
    };
    assert.equal(firstBody.data.totalDelayMinutes, 30);
    assert.equal(
      firstBody.data.estimatedDeparture,
      new Date(plannedDep.getTime() + 30 * 60_000).toISOString(),
    );

    clearRecentSimulatedSms();

    const secondDelay = await fetch(`${baseUrl}/api/trips/${delayedTrip.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        delayMinutes: 30,
        reason: 'Roadwork',
      }),
    });
    assert.equal(secondDelay.status, 200);
    const secondBody = (await secondDelay.json()) as {
      data: {
        status: string;
        totalDelayMinutes: number;
        estimatedDeparture: string | null;
        notificationsSent: number;
      };
    };
    const expected60Iso = new Date(plannedDep.getTime() + 60 * 60_000).toISOString();
    const expected60Eat = formatEthiopianDateTime(new Date(expected60Iso));
    assert.equal(secondBody.data.totalDelayMinutes, 60);
    assert.equal(secondBody.data.estimatedDeparture, expected60Iso);
    assert.equal(secondBody.data.notificationsSent, 3);

    // plannedDeparture itself never changes
    const dbTrip = await db.orm.public.Trip.where({ id: delayedTrip.id }).first();
    assert.equal(dbTrip?.plannedDeparture.toISOString(), plannedDep.toISOString());

    // Audit entries preserve delayMinutes: 30 and record totalDelayMinutes: 30 then 60
    const delayAudits = await db.orm.public.AuditLog.where({
      entityId: delayedTrip.id,
      action: 'TRIP_DELAY_REPORTED',
    })
      .orderBy((a) => a.id.asc())
      .all();
    assert.equal(delayAudits.length, 2);
    assert.equal(
      (delayAudits[0]?.newValue as { delayMinutes?: number; totalDelayMinutes?: number } | null)
        ?.delayMinutes,
      30,
    );
    assert.equal(
      (delayAudits[0]?.newValue as { totalDelayMinutes?: number } | null)?.totalDelayMinutes,
      30,
    );
    assert.equal(
      (delayAudits[1]?.newValue as { delayMinutes?: number } | null)?.delayMinutes,
      30,
    );
    assert.equal(
      (delayAudits[1]?.newValue as { totalDelayMinutes?: number } | null)?.totalDelayMinutes,
      60,
    );

    // SMS in EN, AM, AO show total delay (60) and new departure in EAT
    const smsList = getRecentSimulatedSms();
    assert.equal(smsList.length, 3);
    for (const lang of ['EN', 'AM', 'AO'] as const) {
      const msg = smsList.find((s) => s.lang === lang);
      assert.ok(msg, `Expected SMS for ${lang}`);
      assert.ok(msg.message.includes('60'), `Expected 60 in ${lang} SMS: ${msg.message}`);
      assert.ok(
        msg.message.includes(expected60Eat),
        `Expected ${expected60Eat} in ${lang} SMS: ${msg.message}`,
      );
    }

    // GET /api/trips and GET /api/drivers/trips show totalDelayMinutes & estimatedDeparture
    for (const path of ['/api/trips', '/api/drivers/trips']) {
      const listRes = await fetch(`${baseUrl}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        data: {
          trips: Array<{
            id: string;
            totalDelayMinutes: number;
            estimatedDeparture: string | null;
          }>;
        };
      };
      const delayedRow = listBody.data.trips.find((t) => t.id === delayedTrip.id);
      const undelayedRow = listBody.data.trips.find((t) => t.id === undelayedTrip.id);
      assert.equal(delayedRow?.totalDelayMinutes, 60);
      assert.equal(delayedRow?.estimatedDeparture, expected60Iso);
      assert.equal(undelayedRow?.totalDelayMinutes, 0);
      assert.equal(undelayedRow?.estimatedDeparture, null);
    }

    // Manifest shows totalDelayMinutes & estimatedDeparture
    const manifestDelayedRes = await fetch(
      `${baseUrl}/api/trips/${delayedTrip.id}/manifest`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(manifestDelayedRes.status, 200);
    const manifestDelayedBody = (await manifestDelayedRes.json()) as {
      data: { trip: { totalDelayMinutes: number; estimatedDeparture: string | null } };
    };
    assert.equal(manifestDelayedBody.data.trip.totalDelayMinutes, 60);
    assert.equal(manifestDelayedBody.data.trip.estimatedDeparture, expected60Iso);

    const manifestUndelayedRes = await fetch(
      `${baseUrl}/api/trips/${undelayedTrip.id}/manifest`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    assert.equal(manifestUndelayedRes.status, 200);
    const manifestUndelayedBody = (await manifestUndelayedRes.json()) as {
      data: { trip: { totalDelayMinutes: number; estimatedDeparture: string | null } };
    };
    assert.equal(manifestUndelayedBody.data.trip.totalDelayMinutes, 0);
    assert.equal(manifestUndelayedBody.data.trip.estimatedDeparture, null);

    // A cancelled trip no longer reports a delay or a new departure.
    const cancelRes = await fetch(`${baseUrl}/api/trips/${delayedTrip.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ status: 'Cancelled', reason: 'Vehicle breakdown' }),
    });
    assert.equal(cancelRes.status, 200);
    const afterCancelRes = await fetch(`${baseUrl}/api/trips/${delayedTrip.id}/manifest`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const afterCancelBody = (await afterCancelRes.json()) as typeof manifestDelayedBody;
    assert.equal(afterCancelBody.data.trip.totalDelayMinutes, 0);
    assert.equal(afterCancelBody.data.trip.estimatedDeparture, null);
  });

  it('allows two simultaneous delays on an Approved trip and computes the exact cumulative sum', async () => {
    const envCtx = await createBaseEnv(ids);
    const { driver, vehicle, token } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const now = new Date();
    const plannedDep = new Date(now.getTime() + 4 * 60 * 60_000);

    const approvedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: plannedDep,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    ids.tripIds.push(approvedTrip.id);

    await db.orm.public.Approval.create({
      tripId: approvedTrip.id,
      operatorId: envCtx.operator.id,
      approvalCode: `APR-CONC-${uid()}`,
      capabilityPassed: true,
      decision: 'Approved',
      decidedAt: now,
    });

    const sendDelay = (reason: string) =>
      fetch(`${baseUrl}/api/trips/${approvedTrip.id}/status`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          status: 'Delayed',
          delayMinutes: 30,
          reason,
        }),
      });

    const [r1, r2] = await Promise.all([sendDelay('Delay 1'), sendDelay('Delay 2')]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);

    const b1 = (await r1.json()) as {
      data: { status: string; totalDelayMinutes: number };
    };
    const b2 = (await r2.json()) as {
      data: { status: string; totalDelayMinutes: number };
    };
    assert.equal(b1.data.status, 'Approved');
    assert.equal(b2.data.status, 'Approved');
    assert.deepEqual([b1.data.totalDelayMinutes, b2.data.totalDelayMinutes].sort((a, b) => a - b), [
      30,
      60,
    ]);

    const listRes = await fetch(`${baseUrl}/api/trips`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const listBody = (await listRes.json()) as {
      data: { trips: Array<{ id: string; totalDelayMinutes: number; estimatedDeparture: string | null }> };
    };
    const found = listBody.data.trips.find((t) => t.id === approvedTrip.id);
    assert.equal(found?.totalDelayMinutes, 60);
    assert.equal(
      found?.estimatedDeparture,
      new Date(plannedDep.getTime() + 60 * 60_000).toISOString(),
    );
  });

  it('rejects a delay past license or permit expiry and changes nothing', async () => {
    const envCtx = await createBaseEnv(ids);
    const now = new Date();
    const plannedDep = new Date(now.getTime() + 4 * 60 * 60_000);

    // License expires at plannedDep + 45m
    const licLimit = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
      { licenseExpiry: new Date(plannedDep.getTime() + 45 * 60_000) },
    );

    const trip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: licLimit.driver.id,
      vehicleId: licLimit.vehicle.id,
      plannedDeparture: plannedDep,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    ids.tripIds.push(trip.id);

    // +30m is within licenseExpiry (+45m) -> succeeds
    const okDelay = await fetch(`${baseUrl}/api/trips/${trip.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${licLimit.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        delayMinutes: 30,
        reason: 'First delay ok',
      }),
    });
    assert.equal(okDelay.status, 200);

    const tripBeforeFailedDelay = await db.orm.public.Trip.where({ id: trip.id }).first();

    // Another +30m pushes departure to +60m (> +45m licenseExpiry) -> 403 LICENSE_EXPIRES_BEFORE_DEPARTURE
    const failDelay = await fetch(`${baseUrl}/api/trips/${trip.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${licLimit.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        delayMinutes: 30,
        reason: 'Should not persist',
      }),
    });
    assert.equal(failDelay.status, 403);
    assert.equal(
      ((await failDelay.json()) as { error: { code: string } }).error.code,
      'LICENSE_EXPIRES_BEFORE_DEPARTURE',
    );

    const tripAfterFailedDelay = await db.orm.public.Trip.where({ id: trip.id }).first();
    assert.equal(tripAfterFailedDelay?.status, tripBeforeFailedDelay?.status);
    assert.equal(
      tripAfterFailedDelay?.delayOrCancelNote,
      tripBeforeFailedDelay?.delayOrCancelNote,
    );
    const audits = await db.orm.public.AuditLog.where({
      entityId: trip.id,
      action: 'TRIP_DELAY_REPORTED',
    }).all();
    assert.equal(audits.length, 1);

    // Permit expires before delayed departure -> 403 PERMIT_EXPIRES_BEFORE_DEPARTURE
    const permLimit = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
      { permitExpiry: new Date(plannedDep.getTime() + 20 * 60_000) },
    );
    const trip2 = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: permLimit.driver.id,
      vehicleId: permLimit.vehicle.id,
      plannedDeparture: plannedDep,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    ids.tripIds.push(trip2.id);

    const failPermDelay = await fetch(`${baseUrl}/api/trips/${trip2.id}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${permLimit.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        delayMinutes: 30,
        reason: 'Past permit',
      }),
    });
    assert.equal(failPermDelay.status, 403);
    assert.equal(
      ((await failPermDelay.json()) as { error: { code: string } }).error.code,
      'PERMIT_EXPIRES_BEFORE_DEPARTURE',
    );
    const trip2After = await db.orm.public.Trip.where({ id: trip2.id }).first();
    assert.equal(trip2After?.status, 'Announced');
    assert.equal(trip2After?.delayOrCancelNote, null);
  });

  it('leaves non-delayable trips out of USSD option 4 and shows total delay and new time', async () => {
    const envCtx = await createBaseEnv(ids);
    const { driver, vehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const now = new Date();
    const plannedDep = new Date(now.getTime() + 4 * 60 * 60_000);

    const rejectedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.routeNoDistance.id,
      stationId: envCtx.destStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(now.getTime() + 1 * 60 * 60_000),
      status: 'Rejected',
      isFlagged: true,
      updatedAt: now,
    });
    const approvedTrip = await db.orm.public.Trip.create({
      routeId: envCtx.route100km.id,
      stationId: envCtx.originStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: plannedDep,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    ids.tripIds.push(rejectedTrip.id, approvedTrip.id);

    // Menu option 4 lists only the Approved trip (not Rejected)
    const menuRes = await fetch(`${baseUrl}/api/ussd/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...ussdHeaders },
      body: JSON.stringify({
        sessionId: `ussd-d4-menu-${uid()}`,
        phoneNumber: driver.phone,
        text: '4',
        serviceCode: '*842*4#',
      }),
    });
    assert.equal(menuRes.status, 200);
    const menuBody = (await menuRes.json()) as { data: { type: string; response: string } };
    assert.equal(menuBody.data.type, 'CON');
    assert.ok(menuBody.data.response.includes('1. Addis Ababa->Adama'));
    assert.equal(menuBody.data.response.includes('Adama->Addis Ababa'), false);

    // Report first +30m delay via USSD
    const delay1Res = await fetch(`${baseUrl}/api/ussd/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...ussdHeaders },
      body: JSON.stringify({
        sessionId: `ussd-d4-1-${uid()}`,
        phoneNumber: driver.phone,
        text: '4*1*1*2*1',
        serviceCode: '*842*4#',
      }),
    });
    assert.equal(delay1Res.status, 200);
    const delay1Body = (await delay1Res.json()) as { data: { type: string; response: string } };
    assert.equal(delay1Body.data.type, 'END');
    assert.ok(delay1Body.data.response.includes('+30m total'));
    assert.ok(
      delay1Body.data.response.includes(
        formatShortDateTimeEat(new Date(plannedDep.getTime() + 30 * 60_000)),
      ),
    );

    // Report second +30m delay via USSD -> +60m total and new departure
    const delay2Res = await fetch(`${baseUrl}/api/ussd/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...ussdHeaders },
      body: JSON.stringify({
        sessionId: `ussd-d4-2-${uid()}`,
        phoneNumber: driver.phone,
        text: '4*1*1*2*1',
        serviceCode: '*842*4#',
      }),
    });
    assert.equal(delay2Res.status, 200);
    const delay2Body = (await delay2Res.json()) as { data: { type: string; response: string } };
    assert.equal(delay2Body.data.type, 'END');
    assert.ok(delay2Body.data.response.includes('+60m total'));
    assert.ok(
      delay2Body.data.response.includes(
        formatShortDateTimeEat(new Date(plannedDep.getTime() + 60 * 60_000)),
      ),
    );
  });
});
