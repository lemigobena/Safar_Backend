import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import type {
  DriverAlert,
  DriverAlertsResponse,
} from '../../src/modules/drivers/alerts.service.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  getEthiopianDate,
} from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';

let server: http.Server;
let baseUrl = '';

const ALERT_KEYS = [
  'amountEtb',
  'approvalCode',
  'at',
  'date',
  'destination',
  'id',
  'origin',
  'plannedDeparture',
  'reason',
  'seats',
  'tripId',
  'type',
] as const;

async function deleteAll(): Promise<void> {
  for (const row of await db.orm.public.AuditLog.all()) {
    await db.orm.public.AuditLog.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Payment.all()) {
    await db.orm.public.Payment.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Reservation.all()) {
    await db.orm.public.Reservation.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.DriverSettlement.all()) {
    await db.orm.public.DriverSettlement.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Approval.all()) {
    await db.orm.public.Approval.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.TripRequest.all()) {
    await db.orm.public.TripRequest.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Trip.all()) {
    await db.orm.public.Trip.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Vehicle.all()) {
    await db.orm.public.Vehicle.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Driver.all()) {
    await db.orm.public.Driver.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.StationOperator.all()) {
    await db.orm.public.StationOperator.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.StationManager.all()) {
    await db.orm.public.StationManager.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.RegionalManager.all()) {
    await db.orm.public.RegionalManager.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Route.all()) {
    await db.orm.public.Route.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.FederalManager.all()) {
    await db.orm.public.FederalManager.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Station.all()) {
    await db.orm.public.Station.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Region.all()) {
    await db.orm.public.Region.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Passenger.all()) {
    await db.orm.public.Passenger.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Developer.all()) {
    await db.orm.public.Developer.where({ id: row.id }).delete();
  }
}

async function seedFixture() {
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const dummyHash = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

  const region = await db.orm.public.Region.create({
    name: 'TestRegion-Addis',
    code: 'TR-AA',
    updatedAt: now,
  });
  const originStation = await db.orm.public.Station.create({
    name: 'Mercato Terminal',
    city: 'Addis Ababa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const destStation = await db.orm.public.Station.create({
    name: 'Hawassa Terminal',
    city: 'Hawassa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const thirdStation = await db.orm.public.Station.create({
    name: 'Adama Terminal',
    city: 'Adama',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });

  const outboundRoute = await db.orm.public.Route.create({
    originStationId: originStation.id,
    destinationStationId: destStation.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });
  const returnRoute = await db.orm.public.Route.create({
    originStationId: destStation.id,
    destinationStationId: originStation.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });
  const unrelatedRoute = await db.orm.public.Route.create({
    originStationId: originStation.id,
    destinationStationId: thirdStation.id,
    officialFare: '250.00',
    distanceKm: 95,
    isActive: true,
    updatedAt: now,
  });
  const staleRoute = await db.orm.public.Route.create({
    originStationId: thirdStation.id,
    destinationStationId: destStation.id,
    officialFare: '450.00',
    distanceKm: 200,
    isActive: true,
    updatedAt: now,
  });

  const dev = await db.orm.public.Developer.create({
    name: 'Dev User',
    phone: '+251911000101',
    email: 'dev@safar.test',
    passwordHash: dummyHash,
    updatedAt: now,
  });
  const fedMgr = await db.orm.public.FederalManager.create({
    name: 'Fed Mgr',
    phone: '+251911000102',
    email: 'fed@safar.test',
    passwordHash: dummyHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const regMgr = await db.orm.public.RegionalManager.create({
    name: 'Reg Mgr',
    phone: '+251911000103',
    email: 'reg@safar.test',
    passwordHash: dummyHash,
    regionId: region.id,
    registeredByFedId: fedMgr.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const stnMgr = await db.orm.public.StationManager.create({
    name: 'Stn Mgr',
    phone: '+251911000104',
    email: 'stn@safar.test',
    passwordHash: dummyHash,
    stationId: originStation.id,
    registeredByRegionalId: regMgr.id,
    updatedAt: now,
  });
  const operator = await db.orm.public.StationOperator.create({
    name: 'Olit Operator',
    phone: '+251911000105',
    email: 'op@safar.test',
    passwordHash: dummyHash,
    assignedStationId: originStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });

  const driver = await db.orm.public.Driver.create({
    name: 'Fita Driver',
    phone: '+251911482910',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    nationalId: 'NID-TEST-001',
    licenseNo: 'LIC-TEST-001',
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    assignedRouteId: outboundRoute.id,
    updatedAt: now,
  });
  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: 'ET-3-T1001',
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: driver.id,
    updatedAt: now,
  });

  const otherDriver = await db.orm.public.Driver.create({
    name: 'Other Driver',
    phone: '+251911482911',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    nationalId: 'NID-TEST-002',
    licenseNo: 'LIC-TEST-002',
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    updatedAt: now,
  });
  const otherVehicle = await db.orm.public.Vehicle.create({
    plateNo: 'ET-3-T1002',
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: otherDriver.id,
    updatedAt: now,
  });

  const passenger = await db.orm.public.Passenger.create({
    name: 'Abebe Passenger',
    phone: '+251911223344',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    updatedAt: now,
  });

  const token = signAccessToken({
    sub: driver.id,
    role: 'DRIVER',
    phone: driver.phone,
    preferredLang: driver.preferredLang,
    name: driver.name,
  });
  const passengerToken = signAccessToken({
    sub: passenger.id,
    role: 'PASSENGER',
    phone: passenger.phone,
    preferredLang: passenger.preferredLang,
    name: passenger.name,
  });
  const operatorToken = signAccessToken({
    sub: operator.id,
    role: 'STATION_OPERATOR',
    phone: operator.phone,
    preferredLang: operator.preferredLang,
    name: operator.name,
  });

  return {
    originStation,
    destStation,
    thirdStation,
    outboundRoute,
    returnRoute,
    unrelatedRoute,
    staleRoute,
    operator,
    driver,
    vehicle,
    otherDriver,
    otherVehicle,
    passenger,
    token,
    passengerToken,
    operatorToken,
  };
}

async function getJson<T>(
  path: string,
  token?: string,
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, { headers });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

function assertAllAlertFieldsPresent(alert: DriverAlert): void {
  assert.deepEqual(Object.keys(alert).sort(), [...ALERT_KEYS]);
}

describe('Driver alerts endpoint (GET /api/drivers/alerts)', () => {
  before(async () => {
    server = http.createServer(createApp());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await deleteAll();
  });

  beforeEach(async () => {
    await deleteAll();
  });

  after(async () => {
    await deleteAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  it('returns 401 without a token and 403 for non-driver tokens', async () => {
    const fx = await seedFixture();

    const noTokenRes = await getJson<{ success: boolean }>('/api/drivers/alerts');
    assert.equal(noTokenRes.status, 401);
    assert.equal(noTokenRes.body.success, false);

    const passengerRes = await getJson<{ success: boolean }>(
      '/api/drivers/alerts',
      fx.passengerToken,
    );
    assert.equal(passengerRes.status, 403);
    assert.equal(passengerRes.body.success, false);

    const operatorRes = await getJson<{ success: boolean }>(
      '/api/drivers/alerts',
      fx.operatorToken,
    );
    assert.equal(operatorRes.status, 403);
    assert.equal(operatorRes.body.success, false);
  });

  it('returns approved, rejected with reason, and settlement alerts for this driver only, excludes items older than 14 days and passenger PII', async () => {
    const fx = await seedFixture();
    const now = new Date();
    const dayMs = 24 * 60 * 60_000;

    const approvedDeparture = new Date(now.getTime() + 4 * 60 * 60_000);
    const approvedTrip = await db.orm.public.Trip.create({
      routeId: fx.outboundRoute.id,
      stationId: fx.originStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: approvedDeparture,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    const approvedAt = new Date(now.getTime() - 2 * 60 * 60_000);
    const approvedRow = await db.orm.public.Approval.create({
      tripId: approvedTrip.id,
      operatorId: fx.operator.id,
      capabilityPassed: true,
      decision: 'Approved',
      approvalCode: 'APR-1904',
      reason: 'Should be null on approved alerts',
      decidedAt: approvedAt,
    });

    const rejectedDeparture = new Date(now.getTime() + 6 * 60 * 60_000);
    const rejectedTrip = await db.orm.public.Trip.create({
      routeId: fx.returnRoute.id,
      stationId: fx.destStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: rejectedDeparture,
      status: 'Rejected',
      isFlagged: true,
      updatedAt: now,
    });
    const rejectedAt = new Date(now.getTime() - 3 * 60 * 60_000);
    const rejectedRow = await db.orm.public.Approval.create({
      tripId: rejectedTrip.id,
      operatorId: fx.operator.id,
      capabilityPassed: false,
      decision: 'Rejected',
      approvalCode: 'APR-9999',
      reason: 'Worn front tires',
      decidedAt: rejectedAt,
    });

    const settledAt = new Date(now.getTime() - 60 * 60_000);
    const settlementRow = await db.orm.public.DriverSettlement.create({
      tripId: approvedTrip.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '450.25',
      settledAt,
    });

    // Items older than 14 days must be excluded
    const oldTrip = await db.orm.public.Trip.create({
      routeId: fx.outboundRoute.id,
      stationId: fx.originStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(now.getTime() - 15 * dayMs),
      status: 'Arrived',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Approval.create({
      tripId: oldTrip.id,
      operatorId: fx.operator.id,
      capabilityPassed: true,
      decision: 'Approved',
      approvalCode: 'APR-OLD1',
      decidedAt: new Date(now.getTime() - 15 * dayMs),
    });
    await db.orm.public.DriverSettlement.create({
      tripId: oldTrip.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '999.00',
      settledAt: new Date(now.getTime() - 15 * dayMs),
    });

    // Another driver's approval, settlement, and corridor demand must never be returned
    const otherTrip = await db.orm.public.Trip.create({
      routeId: fx.unrelatedRoute.id,
      stationId: fx.originStation.id,
      driverId: fx.otherDriver.id,
      vehicleId: fx.otherVehicle.id,
      plannedDeparture: new Date(now.getTime() + 5 * 60 * 60_000),
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Approval.create({
      tripId: otherTrip.id,
      operatorId: fx.operator.id,
      capabilityPassed: true,
      decision: 'Approved',
      approvalCode: 'APR-OTHR',
      decidedAt: new Date(now.getTime() - 10 * 60_000),
    });
    await db.orm.public.DriverSettlement.create({
      tripId: otherTrip.id,
      driverId: fx.otherDriver.id,
      operatorId: fx.operator.id,
      amount: '777.00',
      settledAt: new Date(now.getTime() - 5 * 60_000),
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.unrelatedRoute.id,
      requestedDate: ethiopianDateHourToInstant(getEthiopianDate(now), 9, 0),
      seatsRequested: 15,
      channel: 'Mobile',
      createdAt: new Date(now.getTime() - 15 * 60_000),
    });

    const res = await getJson<{
      success: boolean;
      data: DriverAlertsResponse;
    }>('/api/drivers/alerts', fx.token);

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(!Number.isNaN(Date.parse(res.body.data.generatedAt)));

    const serialized = JSON.stringify(res.body);
    assert.equal(serialized.includes(fx.passenger.name), false);
    assert.equal(serialized.includes(fx.passenger.phone), false);

    const { alerts } = res.body.data;
    assert.equal(alerts.length, 3);
    for (const alert of alerts) {
      assertAllAlertFieldsPresent(alert);
    }

    assert.deepEqual(
      alerts.map((a) => a.id),
      [
        `settlement:${settlementRow.id}`,
        `approval:${approvedRow.id}`,
        `approval:${rejectedRow.id}`,
      ],
    );

    const [settlementAlert, approvedAlert, rejectedAlert] = alerts;
    assert.deepEqual(settlementAlert, {
      id: `settlement:${settlementRow.id}`,
      type: 'SETTLEMENT_PAID',
      at: settledAt.toISOString(),
      tripId: approvedTrip.id,
      origin: 'Addis Ababa',
      destination: 'Hawassa',
      plannedDeparture: approvedDeparture.toISOString(),
      approvalCode: null,
      reason: null,
      amountEtb: 450.25,
      seats: null,
      date: null,
    });

    assert.deepEqual(approvedAlert, {
      id: `approval:${approvedRow.id}`,
      type: 'TRIP_APPROVED',
      at: approvedAt.toISOString(),
      tripId: approvedTrip.id,
      origin: 'Addis Ababa',
      destination: 'Hawassa',
      plannedDeparture: approvedDeparture.toISOString(),
      approvalCode: 'APR-1904',
      reason: null,
      amountEtb: null,
      seats: null,
      date: null,
    });

    assert.deepEqual(rejectedAlert, {
      id: `approval:${rejectedRow.id}`,
      type: 'TRIP_REJECTED',
      at: rejectedAt.toISOString(),
      tripId: rejectedTrip.id,
      origin: 'Hawassa',
      destination: 'Addis Ababa',
      plannedDeparture: rejectedDeparture.toISOString(),
      approvalCode: null,
      reason: 'Worn front tires',
      amountEtb: null,
      seats: null,
      date: null,
    });
  });

  it('computes DEMAND_HIGH thresholds (9 -> none, 10 -> level 10, 25 -> level 20 with seats 25 and exact at), covers both directions, and ignores every route but the registered one', async () => {
    const fx = await seedFixture();
    const now = new Date();
    const dayMs = 24 * 60 * 60_000;
    const todayStr = getEthiopianDate(now);
    const tomorrowStr = addDaysToEthiopianDate(todayStr, 1);

    // The driver is registered on outboundRoute -> corridor is outboundRoute + returnRoute
    await db.orm.public.Trip.create({
      routeId: fx.outboundRoute.id,
      stationId: fx.originStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(now.getTime() + 3 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });

    // An old trip on another route does not bring that route's demand
    await db.orm.public.Trip.create({
      routeId: fx.staleRoute.id,
      stationId: fx.thirdStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(now.getTime() - 31 * dayMs),
      status: 'Arrived',
      isFlagged: false,
      updatedAt: now,
    });

    // 1. 9 seats on outboundRoute today -> produces NO alert
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(todayStr, 8, 0),
      seatsRequested: 5,
      channel: 'Mobile',
      createdAt: new Date(now.getTime() - 120 * 60_000),
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(todayStr, 10, 0),
      seatsRequested: 4,
      channel: 'Web',
      createdAt: new Date(now.getTime() - 110 * 60_000),
    });

    // 2. 10 seats on returnRoute (reverse direction) today -> level 10
    const revT1 = new Date(now.getTime() - 100 * 60_000);
    const revT2 = new Date(now.getTime() - 90 * 60_000);
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.returnRoute.id,
      requestedDate: ethiopianDateHourToInstant(todayStr, 9, 0),
      seatsRequested: 4,
      channel: 'Mobile',
      createdAt: revT1,
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.returnRoute.id,
      requestedDate: ethiopianDateHourToInstant(todayStr, 11, 0),
      seatsRequested: 6,
      channel: 'USSD',
      createdAt: revT2,
    });

    // 3. 25 seats on outboundRoute tomorrow -> level 20 with seats 25 and at = outT3
    const outT1 = new Date(now.getTime() - 80 * 60_000);
    const outT2 = new Date(now.getTime() - 70 * 60_000);
    const outT3 = new Date(now.getTime() - 60 * 60_000);
    const outT4 = new Date(now.getTime() - 50 * 60_000);
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(tomorrowStr, 7, 0),
      seatsRequested: 8,
      channel: 'Mobile',
      createdAt: outT1,
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(tomorrowStr, 8, 0),
      seatsRequested: 7,
      channel: 'Mobile',
      createdAt: outT2,
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(tomorrowStr, 9, 0),
      seatsRequested: 6,
      channel: 'Web',
      createdAt: outT3,
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(tomorrowStr, 10, 0),
      seatsRequested: 4,
      channel: 'Mobile',
      createdAt: outT4,
    });

    // 4. Unrelated route (driver never drives) and stale route -> must produce nothing
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.unrelatedRoute.id,
      requestedDate: ethiopianDateHourToInstant(todayStr, 8, 0),
      seatsRequested: 30,
      channel: 'Mobile',
      createdAt: new Date(now.getTime() - 40 * 60_000),
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.staleRoute.id,
      requestedDate: ethiopianDateHourToInstant(todayStr, 8, 0),
      seatsRequested: 30,
      channel: 'Mobile',
      createdAt: new Date(now.getTime() - 30 * 60_000),
    });

    // 5. Day after tomorrow -> outside today & tomorrow window
    const dayAfterTomorrowStr = addDaysToEthiopianDate(todayStr, 2);
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.outboundRoute.id,
      requestedDate: ethiopianDateHourToInstant(dayAfterTomorrowStr, 8, 0),
      seatsRequested: 50,
      channel: 'Mobile',
      createdAt: new Date(now.getTime() - 20 * 60_000),
    });

    const res = await getJson<{
      success: boolean;
      data: DriverAlertsResponse;
    }>('/api/drivers/alerts', fx.token);

    assert.equal(res.status, 200);
    const { alerts } = res.body.data;
    assert.equal(alerts.length, 2);
    for (const alert of alerts) {
      assertAllAlertFieldsPresent(alert);
    }

    assert.deepEqual(alerts, [
      {
        id: `demand:${fx.outboundRoute.id}:${tomorrowStr}:20`,
        type: 'DEMAND_HIGH',
        at: outT3.toISOString(),
        tripId: null,
        origin: 'Addis Ababa',
        destination: 'Hawassa',
        plannedDeparture: null,
        approvalCode: null,
        reason: null,
        amountEtb: null,
        seats: 25,
        date: tomorrowStr,
      },
      {
        id: `demand:${fx.returnRoute.id}:${todayStr}:10`,
        type: 'DEMAND_HIGH',
        at: revT2.toISOString(),
        tripId: null,
        origin: 'Hawassa',
        destination: 'Addis Ababa',
        plannedDeparture: null,
        approvalCode: null,
        reason: null,
        amountEtb: null,
        seats: 10,
        date: todayStr,
      },
    ]);
  });

  it('orders alerts by newest at first then id ascending, and returns at most 50 alerts', async () => {
    const fx = await seedFixture();
    const now = new Date();

    const trip = await db.orm.public.Trip.create({
      routeId: fx.outboundRoute.id,
      stationId: fx.originStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(now.getTime() + 2 * 60 * 60_000),
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });

    const tieTime = new Date(now.getTime() - 5 * 60_000);
    const approvalTie = await db.orm.public.Approval.create({
      tripId: trip.id,
      operatorId: fx.operator.id,
      capabilityPassed: true,
      decision: 'Approved',
      approvalCode: 'APR-TIE1',
      decidedAt: tieTime,
    });
    const settlementTie = await db.orm.public.DriverSettlement.create({
      tripId: trip.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '100.00',
      settledAt: tieTime,
    });

    // Create 50 additional older settlements so total = 52 within 14 days
    const olderIds: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const row = await db.orm.public.DriverSettlement.create({
        tripId: trip.id,
        driverId: fx.driver.id,
        operatorId: fx.operator.id,
        amount: '10.00',
        settledAt: new Date(now.getTime() - (10 + i) * 60_000),
      });
      olderIds.push(row.id);
    }

    const res = await getJson<{
      success: boolean;
      data: DriverAlertsResponse;
    }>('/api/drivers/alerts', fx.token);

    assert.equal(res.status, 200);
    const { alerts } = res.body.data;
    assert.equal(alerts.length, 50);

    // At the tied timestamp, 'approval:...' sorts before 'settlement:...'
    assert.equal(alerts[0]?.id, `approval:${approvalTie.id}`);
    assert.equal(alerts[1]?.id, `settlement:${settlementTie.id}`);

    // The two oldest settlements (i=48, i=49) must be excluded by the 50-item cap
    const returnedIds = new Set(alerts.map((a) => a.id));
    assert.equal(returnedIds.has(`settlement:${olderIds[48]}`), false);
    assert.equal(returnedIds.has(`settlement:${olderIds[49]}`), false);
  });
});
