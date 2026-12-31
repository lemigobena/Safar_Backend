import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../../../src/config/db.js';
import { signAccessToken } from '../../../src/utils/jwt.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  uniquePhone,
  type DriverTestFixtures,
} from './driverTestContext.js';

export const STATION_PASSWORD = 'station-pass-1';

export interface StationTestContext {
  fx: DriverTestFixtures;
  managerEmail: string;
  operatorEmail: string;
  tokens: { manager: string; operator: string; otherManager: string; otherOperator: string; driver: string };
  otherManagerId: string;
  otherOperatorId: string;
  call: (method: string, path: string, token?: string, body?: unknown) => ReturnType<typeof apiRequest<any>>;
  addTrip: (opts?: {
    status?: 'Announced' | 'Boarding' | 'Approved' | 'Departed' | 'Rejected' | 'Cancelled';
    at?: Date;
    otherStation?: boolean;
    isFlagged?: boolean;
    paidSeats?: number;
    expiredDriver?: boolean;
  }) => Promise<string>;
}

/** One station with a manager, an operator, drivers and vehicles, and a second station beside it. */
export async function createStationTestContext(): Promise<StationTestContext> {
  const fx = await createDriverTestFixtures();
  const now = new Date();
  const passwordHash = await bcrypt.hash(STATION_PASSWORD, 4);
  const tag = fx.tag.toLowerCase();
  const managerEmail = `stn-${tag}@safar.test`;
  const operatorEmail = `op-${tag}@safar.test`;
  await db.orm.public.StationManager.where({ id: fx.stnMgrId }).update({ email: managerEmail, passwordHash, updatedAt: now });
  await db.orm.public.StationOperator.where({ id: fx.operatorId }).update({ email: operatorEmail, passwordHash, updatedAt: now });

  const otherManager = await db.orm.public.StationManager.create({
    name: `OtherMgr-${fx.tag}`, phone: uniquePhone('61'), email: `other-mgr-${tag}@safar.test`, passwordHash,
    stationId: fx.destStationId, registeredByRegionalId: fx.regMgrId, updatedAt: now,
  });
  const otherOperator = await db.orm.public.StationOperator.create({
    name: `OtherOp-${fx.tag}`, phone: uniquePhone('62'), email: `other-op-${tag}@safar.test`, passwordHash,
    assignedStationId: fx.destStationId, registeredByManagerId: otherManager.id, updatedAt: now,
  });

  return {
    fx,
    managerEmail,
    operatorEmail,
    otherManagerId: otherManager.id,
    otherOperatorId: otherOperator.id,
    tokens: {
      manager: signAccessToken({ sub: fx.stnMgrId, role: 'STATION_MANAGER', name: 'M' }),
      operator: signAccessToken({ sub: fx.operatorId, role: 'STATION_OPERATOR', name: 'O' }),
      otherManager: signAccessToken({ sub: otherManager.id, role: 'STATION_MANAGER', name: 'M2' }),
      otherOperator: signAccessToken({ sub: otherOperator.id, role: 'STATION_OPERATOR', name: 'O2' }),
      driver: signAccessToken({ sub: fx.driverId, role: 'DRIVER', name: 'D' }),
    },
    call: (method, path, token, body) =>
      apiRequest<any>(fx.baseUrl, method, path, {
        ...(token ? { token } : {}),
        ...(body === undefined ? {} : { body }),
      }),
    addTrip: async (opts = {}) => {
      const trip = await db.orm.public.Trip.create({
        routeId: opts.otherStation ? fx.returnRouteId : fx.outboundRouteId,
        stationId: opts.otherStation ? fx.destStationId : fx.originStationId,
        driverId: opts.expiredDriver ? fx.expiredDriverId : fx.driverId,
        vehicleId: opts.expiredDriver ? fx.expiredVehicleId : fx.vehicleId,
        plannedDeparture: opts.at ?? new Date(),
        status: opts.status ?? 'Announced',
        isFlagged: opts.isFlagged ?? false,
        updatedAt: now,
      });
      for (let seat = 1; seat <= (opts.paidSeats ?? 0); seat += 1) {
        const reservation = await db.orm.public.Reservation.create({
          tripId: trip.id, passengerId: fx.passengerId, seatNo: seat,
          bookingCode: `T-${crypto.randomBytes(6).toString('hex')}`, channel: 'Mobile', status: 'Confirmed', updatedAt: now,
        });
        await db.orm.public.Payment.create({
          reservationId: reservation.id, amount: '650.00', method: 'MobileMoney', status: 'Paid', updatedAt: now,
        });
      }
      return trip.id;
    },
  };
}

export async function deleteStationTrips(ctx: StationTestContext): Promise<void> {
  const { fx } = ctx;
  for (const routeId of [fx.outboundRouteId, fx.returnRouteId]) {
    for (const { id: tripId } of await db.orm.public.Trip.where({ routeId }).all()) {
      for (const { id } of await db.orm.public.Reservation.where({ tripId }).all()) {
        await db.orm.public.Payment.where({ reservationId: id }).deleteAll();
      }
      await db.orm.public.Reservation.where({ tripId }).deleteAll();
      await db.orm.public.TripFlag.where({ tripId }).deleteAll();
      await db.orm.public.Approval.where({ tripId }).deleteAll();
      await db.orm.public.DriverSettlement.where({ tripId }).deleteAll();
      await db.orm.public.Trip.where({ id: tripId }).delete();
    }
  }
}

export async function cleanupStationTestContext(ctx: StationTestContext): Promise<void> {
  const { fx } = ctx;
  await deleteStationTrips(ctx);
  for (const registeredByOperatorId of [fx.operatorId, ctx.otherOperatorId]) {
    for (const driver of await db.orm.public.Driver.where({ registeredByOperatorId }).all()) {
      if (driver.id === fx.driverId || driver.id === fx.expiredDriverId) continue;
      await db.orm.public.Vehicle.where({ driverId: driver.id }).deleteAll();
      await db.orm.public.Driver.where({ id: driver.id }).delete();
    }
  }
  for (const registeredByManagerId of [fx.stnMgrId, ctx.otherManagerId]) {
    for (const { id } of await db.orm.public.StationOperator.where({ registeredByManagerId }).all()) {
      if (id !== fx.operatorId) await db.orm.public.StationOperator.where({ id }).delete();
    }
  }
  for (const actorId of [fx.stnMgrId, ctx.otherManagerId, ctx.otherOperatorId]) {
    await db.orm.public.AuditLog.where({ actorId }).deleteAll();
  }
  await db.orm.public.StationManager.where({ id: ctx.otherManagerId }).delete();
  await cleanupDriverTestFixtures(fx);
  await closeTestServer(fx.server);
}
