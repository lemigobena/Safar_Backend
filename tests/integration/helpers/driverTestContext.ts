import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import bcrypt from 'bcryptjs';
import { app } from '../../../src/app.js';
import { db } from '../../../src/config/db.js';

export interface ApiResponse<T = unknown> {
  status: number;
  body: {
    success: boolean;
    data: T;
    meta?: Record<string, unknown>;
    error?: { code: string; message: string; details?: unknown };
  };
}

export interface DriverTestFixtures {
  tag: string;
  server: Server;
  baseUrl: string;
  regionId: string;
  originStationId: string;
  destStationId: string;
  outboundRouteId: string;
  returnRouteId: string;
  devId: string;
  fedMgrId: string;
  regMgrId: string;
  stnMgrId: string;
  operatorId: string;
  driverId: string;
  driverPhone: string;
  expiredDriverId: string;
  expiredDriverPhone: string;
  vehicleId: string;
  expiredVehicleId: string;
  passengerId: string;
  passengerPhone: string;
}

export function uniquePhone(seedDigit: string): string {
  const num = String(Math.floor(100000 + Math.random() * 899999));
  return `+2519${num}${seedDigit.slice(0, 2).padStart(2, '0')}`;
}

export async function apiRequest<T = unknown>(
  baseUrl: string,
  method: string,
  path: string,
  options?: { token?: string; body?: unknown; headers?: Record<string, string> },
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {};
  if (options?.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options?.headers) {
    Object.assign(headers, options.headers);
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  const body = (await res.json()) as ApiResponse<T>['body'];
  return { status: res.status, body };
}

export async function createDriverTestFixtures(): Promise<DriverTestFixtures> {
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const tag = crypto.randomBytes(4).toString('hex').toUpperCase();
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const lastMonth = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  const passHash = await bcrypt.hash('123456', 10);

  const region = await db.orm.public.Region.create({
    name: `TestRegion-${tag}`,
    code: `TR-${tag}`,
    updatedAt: now,
  });
  const originStation = await db.orm.public.Station.create({
    name: `Mercato-${tag}`,
    city: `Addis-${tag}`,
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const destStation = await db.orm.public.Station.create({
    name: `Hawassa-${tag}`,
    city: `Hawassa-${tag}`,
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

  const dev = await db.orm.public.Developer.create({
    name: `Dev-${tag}`,
    phone: uniquePhone('10'),
    email: `dev-${tag}@safar.test`,
    passwordHash: passHash,
    updatedAt: now,
  });
  const fedMgr = await db.orm.public.FederalManager.create({
    name: `Fed-${tag}`,
    phone: uniquePhone('11'),
    email: `fed-${tag}@safar.test`,
    passwordHash: passHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const regMgr = await db.orm.public.RegionalManager.create({
    name: `Reg-${tag}`,
    phone: uniquePhone('12'),
    email: `reg-${tag}@safar.test`,
    passwordHash: passHash,
    regionId: region.id,
    registeredByFedId: fedMgr.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const stnMgr = await db.orm.public.StationManager.create({
    name: `Stn-${tag}`,
    phone: uniquePhone('13'),
    email: `stn-${tag}@safar.test`,
    passwordHash: passHash,
    stationId: originStation.id,
    registeredByRegionalId: regMgr.id,
    updatedAt: now,
  });
  const operator = await db.orm.public.StationOperator.create({
    name: `Op-${tag}`,
    phone: uniquePhone('14'),
    email: `op-${tag}@safar.test`,
    passwordHash: passHash,
    assignedStationId: originStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });

  const driverPhone = uniquePhone('21');
  const driver = await db.orm.public.Driver.create({
    name: `Fita-${tag}`,
    phone: driverPhone,
    passwordHash: passHash,
    preferredLang: 'EN',
    nationalId: `NID-${tag}-1`,
    licenseNo: `LIC-${tag}-1`,
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    assignedRouteId: outboundRoute.id,
    updatedAt: now,
  });

  const expiredDriverPhone = uniquePhone('22');
  const expiredDriver = await db.orm.public.Driver.create({
    name: `Expired-${tag}`,
    phone: expiredDriverPhone,
    passwordHash: passHash,
    preferredLang: 'EN',
    nationalId: `NID-${tag}-2`,
    licenseNo: `LIC-${tag}-2`,
    licenseExpiry: lastMonth,
    registeredByOperatorId: operator.id,
    assignedRouteId: outboundRoute.id,
    updatedAt: now,
  });

  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: `ET-${tag}-1`,
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: driver.id,
    updatedAt: now,
  });

  const expiredVehicle = await db.orm.public.Vehicle.create({
    plateNo: `ET-${tag}-2`,
    seatCapacity: 14,
    permitExpiry: lastMonth,
    driverId: expiredDriver.id,
    updatedAt: now,
  });

  const passengerPhone = uniquePhone('31');
  const passenger = await db.orm.public.Passenger.create({
    name: `Pax-${tag}`,
    phone: passengerPhone,
    passwordHash: passHash,
    preferredLang: 'AM',
    updatedAt: now,
  });

  return {
    tag,
    server,
    baseUrl,
    regionId: region.id,
    originStationId: originStation.id,
    destStationId: destStation.id,
    outboundRouteId: outboundRoute.id,
    returnRouteId: returnRoute.id,
    devId: dev.id,
    fedMgrId: fedMgr.id,
    regMgrId: regMgr.id,
    stnMgrId: stnMgr.id,
    operatorId: operator.id,
    driverId: driver.id,
    driverPhone,
    expiredDriverId: expiredDriver.id,
    expiredDriverPhone,
    vehicleId: vehicle.id,
    expiredVehicleId: expiredVehicle.id,
    passengerId: passenger.id,
    passengerPhone,
  };
}

export async function cleanupOrphanedTestRegions(): Promise<void> {
  const regions = await db.orm.public.Region.all();
  for (const region of regions) {
    if (!region.name.startsWith('TestRegion-') && !region.code.startsWith('TR-')) {
      continue;
    }
    const stations = await db.orm.public.Station.where({ regionId: region.id }).all();
    const stationIds = new Set(stations.map((s) => s.id));
    const allRoutes = await db.orm.public.Route.all();
    const routes = allRoutes.filter(
      (r) => stationIds.has(r.originStationId) || stationIds.has(r.destinationStationId),
    );
    const routeIds = new Set(routes.map((r) => r.id));

    const regMgrs = await db.orm.public.RegionalManager.where({ regionId: region.id }).all();
    const regMgrIds = new Set(regMgrs.map((m) => m.id));
    const stnMgrs = (await db.orm.public.StationManager.all()).filter(
      (m) => stationIds.has(m.stationId) || regMgrIds.has(m.registeredByRegionalId),
    );
    const stnMgrIds = new Set(stnMgrs.map((m) => m.id));
    const operators = (await db.orm.public.StationOperator.all()).filter(
      (o) => stationIds.has(o.assignedStationId) || stnMgrIds.has(o.registeredByManagerId),
    );
    const operatorIds = new Set(operators.map((o) => o.id));
    const drivers = (await db.orm.public.Driver.all()).filter((d) =>
      operatorIds.has(d.registeredByOperatorId),
    );
    const driverIds = new Set(drivers.map((d) => d.id));
    const vehicles = (await db.orm.public.Vehicle.all()).filter((v) =>
      driverIds.has(v.driverId),
    );
    const vehicleIds = new Set(vehicles.map((v) => v.id));

    const trips = (await db.orm.public.Trip.all()).filter(
      (t) =>
        driverIds.has(t.driverId) ||
        stationIds.has(t.stationId) ||
        routeIds.has(t.routeId) ||
        vehicleIds.has(t.vehicleId),
    );
    const tripIds = new Set(trips.map((t) => t.id));

    const reservations = (await db.orm.public.Reservation.all()).filter((r) =>
      tripIds.has(r.tripId),
    );
    const reservationIds = new Set(reservations.map((r) => r.id));

    const payments = (await db.orm.public.Payment.all()).filter(
      (p) =>
        reservationIds.has(p.reservationId) ||
        (p.collectedByOperatorId != null && operatorIds.has(p.collectedByOperatorId)),
    );
    for (const p of payments) {
      await db.orm.public.Payment.where({ id: p.id }).delete();
    }
    for (const res of reservations) {
      await db.orm.public.Reservation.where({ id: res.id }).delete();
    }
    const tripRequests = (await db.orm.public.TripRequest.all()).filter((tr) =>
      routeIds.has(tr.routeId),
    );
    for (const tr of tripRequests) {
      await db.orm.public.TripRequest.where({ id: tr.id }).delete();
    }
    for (const routeId of routeIds) {
      await db.orm.public.QueueRequest.where({ routeId }).deleteAll();
    }
    const approvals = (await db.orm.public.Approval.all()).filter(
      (a) => tripIds.has(a.tripId) || operatorIds.has(a.operatorId),
    );
    for (const a of approvals) {
      await db.orm.public.Approval.where({ id: a.id }).delete();
    }
    const settlements = (await db.orm.public.DriverSettlement.all()).filter(
      (s) => tripIds.has(s.tripId) || driverIds.has(s.driverId) || operatorIds.has(s.operatorId),
    );
    for (const s of settlements) {
      await db.orm.public.DriverSettlement.where({ id: s.id }).delete();
    }
    for (const t of trips) {
      await db.orm.public.Trip.where({ id: t.id }).delete();
    }
    for (const v of vehicles) {
      await db.orm.public.Vehicle.where({ id: v.id }).delete();
    }
    for (const d of drivers) {
      await db.orm.public.Driver.where({ id: d.id }).delete();
    }
    for (const o of operators) {
      await db.orm.public.StationOperator.where({ id: o.id }).delete();
    }
    for (const sm of stnMgrs) {
      await db.orm.public.StationManager.where({ id: sm.id }).delete();
    }
    for (const rm of regMgrs) {
      await db.orm.public.RegionalManager.where({ id: rm.id }).delete();
    }
    for (const r of routes) {
      await db.orm.public.Route.where({ id: r.id }).delete();
    }
    for (const st of stations) {
      await db.orm.public.Station.where({ id: st.id }).delete();
    }
    await db.orm.public.Region.where({ id: region.id }).delete();

    for (const rm of regMgrs) {
      const fed = await db.orm.public.FederalManager.where({ id: rm.registeredByFedId }).first();
      if (fed && fed.email.endsWith('@safar.test')) {
        await db.orm.public.FederalManager.where({ id: fed.id }).delete();
      }
      const dev = await db.orm.public.Developer.where({ id: rm.registeredByDevId }).first();
      if (dev && dev.email.endsWith('@safar.test')) {
        await db.orm.public.Developer.where({ id: dev.id }).delete();
      }
    }
  }

  const passengers = await db.orm.public.Passenger.all();
  for (const p of passengers) {
    if (!p.name.startsWith('Pax-')) continue;
    const leftoverRes = await db.orm.public.Reservation.where({ passengerId: p.id }).all();
    const leftoverReq = await db.orm.public.TripRequest.where({ passengerId: p.id }).all();
    if (leftoverRes.length === 0 && leftoverReq.length === 0) {
      await db.orm.public.Passenger.where({ id: p.id }).delete();
    }
  }
}

export async function cleanupDriverTestFixtures(fx: DriverTestFixtures): Promise<void> {
  const tripIds = new Set<string>();
  for (const t of await db.orm.public.Trip.where({ driverId: fx.driverId }).all()) {
    tripIds.add(t.id);
  }
  for (const t of await db.orm.public.Trip.where({ driverId: fx.expiredDriverId }).all()) {
    tripIds.add(t.id);
  }
  for (const rId of [fx.outboundRouteId, fx.returnRouteId]) {
    for (const t of await db.orm.public.Trip.where({ routeId: rId }).all()) {
      tripIds.add(t.id);
    }
  }

  const reservationIds = new Set<string>();
  for (const tId of tripIds) {
    for (const r of await db.orm.public.Reservation.where({ tripId: tId }).all()) {
      reservationIds.add(r.id);
    }
  }
  for (const r of await db.orm.public.Reservation.where({ passengerId: fx.passengerId }).all()) {
    reservationIds.add(r.id);
  }

  for (const rId of reservationIds) {
    await db.orm.public.Payment.where({ reservationId: rId }).deleteAll();
  }
  await db.orm.public.Payment.where({ collectedByOperatorId: fx.operatorId }).deleteAll();

  for (const rId of reservationIds) {
    await db.orm.public.Reservation.where({ id: rId }).deleteAll();
  }

  await db.orm.public.TripRequest.where({ passengerId: fx.passengerId }).deleteAll();
  await db.orm.public.TripRequest.where({ routeId: fx.outboundRouteId }).deleteAll();
  await db.orm.public.TripRequest.where({ routeId: fx.returnRouteId }).deleteAll();

  for (const routeId of [fx.outboundRouteId, fx.returnRouteId]) {
    for (const q of await db.orm.public.QueueRequest.where({ routeId }).all()) {
      await db.orm.public.AuditLog.where({ entityId: q.id }).deleteAll();
    }
    await db.orm.public.QueueRequest.where({ routeId }).deleteAll();
  }

  for (const tId of tripIds) {
    await db.orm.public.Approval.where({ tripId: tId }).deleteAll();
    await db.orm.public.DriverSettlement.where({ tripId: tId }).deleteAll();
    await db.orm.public.Trip.where({ id: tId }).deleteAll();
  }
  await db.orm.public.Approval.where({ operatorId: fx.operatorId }).deleteAll();
  await db.orm.public.DriverSettlement.where({ operatorId: fx.operatorId }).deleteAll();

  await db.orm.public.Vehicle.where({ driverId: fx.driverId }).deleteAll();
  await db.orm.public.Vehicle.where({ driverId: fx.expiredDriverId }).deleteAll();
  await db.orm.public.Driver.where({ id: fx.driverId }).delete();
  await db.orm.public.Driver.where({ id: fx.expiredDriverId }).delete();
  await db.orm.public.Passenger.where({ id: fx.passengerId }).delete();

  await db.orm.public.StationOperator.where({ id: fx.operatorId }).delete();
  await db.orm.public.StationManager.where({ id: fx.stnMgrId }).delete();
  await db.orm.public.RegionalManager.where({ id: fx.regMgrId }).delete();
  await db.orm.public.FederalManager.where({ id: fx.fedMgrId }).delete();
  await db.orm.public.Developer.where({ id: fx.devId }).delete();

  await db.orm.public.Route.where({ id: fx.outboundRouteId }).delete();
  await db.orm.public.Route.where({ id: fx.returnRouteId }).delete();
  await db.orm.public.Station.where({ id: fx.originStationId }).delete();
  await db.orm.public.Station.where({ id: fx.destStationId }).delete();
  await db.orm.public.Region.where({ id: fx.regionId }).delete();

  for (const actorId of [fx.driverId, fx.expiredDriverId, fx.passengerId, fx.operatorId]) {
    await db.orm.public.AuditLog.where({ actorId }).deleteAll();
  }
  for (const tId of tripIds) {
    await db.orm.public.AuditLog.where({ entityId: tId }).deleteAll();
  }
}

export async function closeTestServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}
