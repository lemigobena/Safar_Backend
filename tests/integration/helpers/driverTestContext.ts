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
  options?: { token?: string; body?: unknown },
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {};
  if (options?.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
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

export async function closeTestServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}
