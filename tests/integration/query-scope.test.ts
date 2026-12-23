import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import {
  ethiopianDateHourToInstant,
  getEthiopianDayBounds,
} from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';

let server: http.Server;
let baseUrl = '';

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
    name: 'TestRegion-Scope',
    code: 'TR-SC',
    updatedAt: now,
  });
  const addisStation = await db.orm.public.Station.create({
    name: 'Mercato Terminal',
    city: 'Addis Ababa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const hawassaStation = await db.orm.public.Station.create({
    name: 'Hawassa Terminal',
    city: 'Hawassa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const adamaStation = await db.orm.public.Station.create({
    name: 'Adama Terminal',
    city: 'Adama',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });

  const routeOut = await db.orm.public.Route.create({
    originStationId: addisStation.id,
    destinationStationId: hawassaStation.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });
  const routeRet = await db.orm.public.Route.create({
    originStationId: hawassaStation.id,
    destinationStationId: addisStation.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });
  const routeOtherOut = await db.orm.public.Route.create({
    originStationId: addisStation.id,
    destinationStationId: adamaStation.id,
    officialFare: '220.00',
    distanceKm: 99,
    isActive: true,
    updatedAt: now,
  });
  const routeOtherRet = await db.orm.public.Route.create({
    originStationId: adamaStation.id,
    destinationStationId: addisStation.id,
    officialFare: '220.00',
    distanceKm: 99,
    isActive: true,
    updatedAt: now,
  });

  const dev = await db.orm.public.Developer.create({
    name: 'Dev Scope',
    phone: '+251911000201',
    email: 'dev.scope@safar.test',
    passwordHash: dummyHash,
    updatedAt: now,
  });
  const fedMgr = await db.orm.public.FederalManager.create({
    name: 'Fed Scope',
    phone: '+251911000202',
    email: 'fed.scope@safar.test',
    passwordHash: dummyHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const regMgr = await db.orm.public.RegionalManager.create({
    name: 'Reg Scope',
    phone: '+251911000203',
    email: 'reg.scope@safar.test',
    passwordHash: dummyHash,
    regionId: region.id,
    registeredByFedId: fedMgr.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const stnMgr = await db.orm.public.StationManager.create({
    name: 'Stn Scope',
    phone: '+251911000204',
    email: 'stn.scope@safar.test',
    passwordHash: dummyHash,
    stationId: addisStation.id,
    registeredByRegionalId: regMgr.id,
    updatedAt: now,
  });
  const operator = await db.orm.public.StationOperator.create({
    name: 'Op Scope',
    phone: '+251911000205',
    email: 'op.scope@safar.test',
    passwordHash: dummyHash,
    assignedStationId: addisStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });

  const driver = await db.orm.public.Driver.create({
    name: 'Driver One',
    phone: '+251911482920',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    nationalId: 'NID-SCOPE-001',
    licenseNo: 'LIC-SCOPE-001',
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    updatedAt: now,
  });
  const otherDriver = await db.orm.public.Driver.create({
    name: 'Driver Two',
    phone: '+251911482921',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    nationalId: 'NID-SCOPE-002',
    licenseNo: 'LIC-SCOPE-002',
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    updatedAt: now,
  });

  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: 'ET-3-S1001',
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: driver.id,
    updatedAt: now,
  });
  const otherVehicle = await db.orm.public.Vehicle.create({
    plateNo: 'ET-3-S1002',
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: otherDriver.id,
    updatedAt: now,
  });

  const passenger = await db.orm.public.Passenger.create({
    name: 'Passenger Scope',
    phone: '+251911223355',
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

  return {
    addisStation,
    hawassaStation,
    adamaStation,
    routeOut,
    routeRet,
    routeOtherOut,
    routeOtherRet,
    driver,
    otherDriver,
    vehicle,
    otherVehicle,
    passenger,
    token,
  };
}

async function getJson<T>(path: string, token: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe('Query scope for demand and trip list', () => {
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

  it('scopes demand to exact Ethiopian day bounds, routes, windows, active statuses, and unexpired locks', async () => {
    const fx = await seedFixture();
    const now = new Date();
    const targetDate = '2026-12-25';
    const { start, end } = getEthiopianDayBounds(targetDate);

    // 1. Trip at exact start of Ethiopian day (included, window 00-02)
    const tripAtStart = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: start,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'Q-S-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 2,
      bookingCode: 'Q-S-2',
      channel: 'Web',
      status: 'Confirmed',
      updatedAt: now,
    });
    // Valid lock -> counted
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 3,
      bookingCode: 'Q-S-3',
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: new Date(now.getTime() + 15 * 60_000),
      updatedAt: now,
    });
    // Expired lock -> excluded
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 4,
      bookingCode: 'Q-S-4',
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: new Date(now.getTime() - 60_000),
      updatedAt: now,
    });
    // Cancelled reservation -> excluded
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 5,
      bookingCode: 'Q-S-5',
      channel: 'Mobile',
      status: 'Cancelled',
      updatedAt: now,
    });

    // 2. Trip 1ms before end of Ethiopian day (included, window 22-24)
    const tripBeforeEnd = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(end.getTime() - 1),
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripBeforeEnd.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'Q-E-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    // 3. Trip at exact end of Ethiopian day (excluded: belongs to next day)
    const tripAtEnd = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: end,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtEnd.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'Q-NEXT-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    // 4. Trip 1ms before start (excluded: previous day)
    const tripBeforeStart = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(start.getTime() - 1),
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripBeforeStart.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'Q-PREV-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    // 5. Cancelled trip on targetDate (excluded)
    const cancelledTrip = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: ethiopianDateHourToInstant(targetDate, 8, 0),
      status: 'Cancelled',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: cancelledTrip.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'Q-CAN-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    // 6. Trip on other corridor (Addis -> Adama) on targetDate at 10:00 EAT (10-12)
    const otherCorridorTrip = await db.orm.public.Trip.create({
      routeId: fx.routeOtherOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.otherDriver.id,
      vehicleId: fx.otherVehicle.id,
      plannedDeparture: ethiopianDateHourToInstant(targetDate, 10, 0),
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: otherCorridorTrip.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'Q-OTH-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    // TripRequests at exact boundaries and across routes
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.routeOut.id,
      requestedDate: start,
      seatsRequested: 2,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.routeOut.id,
      requestedDate: new Date(end.getTime() - 1),
      seatsRequested: 3,
      channel: 'Web',
    });
    // Excluded: exact end and before start
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.routeOut.id,
      requestedDate: end,
      seatsRequested: 10,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.routeOut.id,
      requestedDate: new Date(start.getTime() - 1),
      seatsRequested: 11,
      channel: 'Mobile',
    });
    // Reverse route request on targetDate (01:00 EAT -> 00-02)
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.routeRet.id,
      requestedDate: ethiopianDateHourToInstant(targetDate, 1, 0),
      seatsRequested: 4,
      channel: 'USSD',
    });
    // Other route request on targetDate (10:30 EAT -> 10-12)
    await db.orm.public.TripRequest.create({
      passengerId: fx.passenger.id,
      routeId: fx.routeOtherOut.id,
      requestedDate: ethiopianDateHourToInstant(targetDate, 10, 30),
      seatsRequested: 7,
      channel: 'Mobile',
    });

    type DemandResponse = {
      success: boolean;
      data: {
        date: string;
        window: string | null;
        corridors: Array<{
          outbound: {
            routeId: string | null;
            reservedSeats: number;
            requestedSeats: number;
            totalWaiting: number;
          };
          returnDirection: {
            routeId: string | null;
            reservedSeats: number;
            requestedSeats: number;
            totalWaiting: number;
          };
          totalWaiting: number;
        }>;
      };
    };

    // A. Without routeId or window
    const allRes = await getJson<DemandResponse>(
      `/api/drivers/demand?date=${targetDate}`,
      fx.token,
    );
    assert.equal(allRes.status, 200);
    assert.equal(allRes.body.data.corridors.length, 2);

    const hawassaCorridor = allRes.body.data.corridors.find(
      (c) => c.outbound.routeId === fx.routeOut.id || c.returnDirection.routeId === fx.routeOut.id,
    );
    assert.ok(hawassaCorridor);
    const outDir =
      hawassaCorridor.outbound.routeId === fx.routeOut.id
        ? hawassaCorridor.outbound
        : hawassaCorridor.returnDirection;
    const retDir =
      hawassaCorridor.outbound.routeId === fx.routeRet.id
        ? hawassaCorridor.outbound
        : hawassaCorridor.returnDirection;
    assert.equal(outDir.reservedSeats, 4);
    assert.equal(outDir.requestedSeats, 5);
    assert.equal(outDir.totalWaiting, 9);
    assert.equal(retDir.reservedSeats, 0);
    assert.equal(retDir.requestedSeats, 4);
    assert.equal(retDir.totalWaiting, 4);

    const adamaCorridor = allRes.body.data.corridors.find(
      (c) =>
        c.outbound.routeId === fx.routeOtherOut.id ||
        c.returnDirection.routeId === fx.routeOtherOut.id,
    );
    assert.ok(adamaCorridor);
    assert.equal(adamaCorridor.totalWaiting, 8);

    // B. With routeId only -> only selected route + reverse
    const routeRes = await getJson<DemandResponse>(
      `/api/drivers/demand?date=${targetDate}&routeId=${fx.routeOut.id}`,
      fx.token,
    );
    assert.equal(routeRes.status, 200);
    assert.equal(routeRes.body.data.corridors.length, 1);
    const onlyCorridor = routeRes.body.data.corridors[0]!;
    assert.equal(onlyCorridor.outbound.routeId, fx.routeOut.id);
    assert.equal(onlyCorridor.outbound.totalWaiting, 9);
    assert.equal(onlyCorridor.returnDirection.routeId, fx.routeRet.id);
    assert.equal(onlyCorridor.returnDirection.totalWaiting, 4);

    // C. With window=00-02 and no routeId
    const winRes = await getJson<DemandResponse>(
      `/api/drivers/demand?date=${targetDate}&window=00-02`,
      fx.token,
    );
    assert.equal(winRes.status, 200);
    const winHawassa = winRes.body.data.corridors.find(
      (c) => c.outbound.routeId === fx.routeOut.id || c.returnDirection.routeId === fx.routeOut.id,
    )!;
    const winOut =
      winHawassa.outbound.routeId === fx.routeOut.id
        ? winHawassa.outbound
        : winHawassa.returnDirection;
    const winRet =
      winHawassa.outbound.routeId === fx.routeRet.id
        ? winHawassa.outbound
        : winHawassa.returnDirection;
    assert.equal(winOut.reservedSeats, 3);
    assert.equal(winOut.requestedSeats, 2);
    assert.equal(winRet.requestedSeats, 4);
    const winAdama = winRes.body.data.corridors.find(
      (c) =>
        c.outbound.routeId === fx.routeOtherOut.id ||
        c.returnDirection.routeId === fx.routeOtherOut.id,
    )!;
    assert.equal(winAdama.totalWaiting, 0);

    // D. With routeId and window=22-24
    const bothRes = await getJson<DemandResponse>(
      `/api/drivers/demand?date=${targetDate}&routeId=${fx.routeOut.id}&window=22-24`,
      fx.token,
    );
    assert.equal(bothRes.status, 200);
    assert.equal(bothRes.body.data.corridors.length, 1);
    const bothCorridor = bothRes.body.data.corridors[0]!;
    assert.equal(bothCorridor.outbound.reservedSeats, 1);
    assert.equal(bothCorridor.outbound.requestedSeats, 3);
    assert.equal(bothCorridor.returnDirection.totalWaiting, 0);
  });

  it('filters trip list by status and Ethiopian date, excludes expired locks, and pages without repeats across equal departures', async () => {
    const fx = await seedFixture();
    const now = new Date();
    const targetDate = '2026-12-25';
    const { start, end } = getEthiopianDayBounds(targetDate);
    const sharedDep = ethiopianDateHourToInstant(targetDate, 8, 0);

    // Three trips with the exact same plannedDeparture to test deterministic id tie-breaking
    await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: sharedDep,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: sharedDep,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: sharedDep,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });

    // Trip at exact start of 2026-12-25 with Confirmed, active Locked, expired Locked, and Cancelled reservations
    const tripAtStart = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: start,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'L-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 2,
      bookingCode: 'L-2',
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: new Date(now.getTime() + 10 * 60_000),
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 3,
      bookingCode: 'L-3',
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: new Date(now.getTime() - 10_000),
      updatedAt: now,
    });
    await db.orm.public.Reservation.create({
      tripId: tripAtStart.id,
      passengerId: fx.passenger.id,
      seatNo: 4,
      bookingCode: 'L-4',
      channel: 'Mobile',
      status: 'Cancelled',
      updatedAt: now,
    });

    // Trip 1ms before end of 2026-12-25
    await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(end.getTime() - 1),
      status: 'Cancelled',
      isFlagged: false,
      updatedAt: now,
    });

    // Trip at exact end (belongs to 2026-12-26)
    const nextDayTrip = await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: end,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });

    // Another driver's trip (must not appear)
    await db.orm.public.Trip.create({
      routeId: fx.routeOut.id,
      stationId: fx.addisStation.id,
      driverId: fx.otherDriver.id,
      vehicleId: fx.otherVehicle.id,
      plannedDeparture: sharedDep,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });

    type TripsListResponse = {
      success: boolean;
      data: {
        trips: Array<{
          id: string;
          status: string;
          plannedDeparture: string;
          bookedSeats: number;
          lockedSeats: number;
          availableSeats: number;
        }>;
      };
    };

    const unpaged = await getJson<TripsListResponse>('/api/drivers/trips', fx.token);
    assert.equal(unpaged.status, 200);
    assert.equal(unpaged.body.data.trips.length, 6);

    const startRow = unpaged.body.data.trips.find((t) => t.id === tripAtStart.id);
    assert.ok(startRow);
    assert.equal(startRow.bookedSeats, 1);
    assert.equal(startRow.lockedSeats, 1);
    assert.equal(startRow.availableSeats, 42);

    const expectedIds = unpaged.body.data.trips.map((t) => t.id);

    // Verify paging with limit=2 across all pages produces exact sequence without repeats or misses
    const pagedIds: string[] = [];
    for (let offset = 0; offset <= 6; offset += 2) {
      const page = await getJson<TripsListResponse>(
        `/api/drivers/trips?limit=2&offset=${offset}`,
        fx.token,
      );
      assert.equal(page.status, 200);
      pagedIds.push(...page.body.data.trips.map((t) => t.id));
    }
    assert.equal(pagedIds.length, expectedIds.length);
    assert.equal(new Set(pagedIds).size, expectedIds.length);
    assert.deepEqual(pagedIds, expectedIds);

    // Date filter excludes nextDayTrip at exact end
    const dateFiltered = await getJson<TripsListResponse>(
      `/api/drivers/trips?date=${targetDate}`,
      fx.token,
    );
    assert.equal(dateFiltered.status, 200);
    assert.equal(dateFiltered.body.data.trips.length, 5);
    assert.equal(
      dateFiltered.body.data.trips.some((t) => t.id === nextDayTrip.id),
      false,
    );

    // Status filter
    const statusFiltered = await getJson<TripsListResponse>(
      '/api/drivers/trips?status=Approved',
      fx.token,
    );
    assert.equal(statusFiltered.status, 200);
    assert.equal(statusFiltered.body.data.trips.length, 3);
    assert.ok(statusFiltered.body.data.trips.every((t) => t.status === 'Approved'));

    // Combined status + date + paging
    const combinedPage = await getJson<TripsListResponse>(
      `/api/drivers/trips?date=${targetDate}&status=Approved&limit=1&offset=1`,
      fx.token,
    );
    assert.equal(combinedPage.status, 200);
    assert.equal(combinedPage.body.data.trips.length, 1);

    // Validation bounds for limit and offset
    const badLimitLow = await getJson<{ success: boolean }>(
      '/api/drivers/trips?limit=0',
      fx.token,
    );
    assert.equal(badLimitLow.status, 400);

    const badLimitHigh = await getJson<{ success: boolean }>(
      '/api/drivers/trips?limit=201',
      fx.token,
    );
    assert.equal(badLimitHigh.status, 400);

    const badOffset = await getJson<{ success: boolean }>(
      '/api/drivers/trips?offset=-1',
      fx.token,
    );
    assert.equal(badOffset.status, 400);
  });
});
