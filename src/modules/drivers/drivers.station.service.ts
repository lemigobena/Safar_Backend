import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { formatDriverPinSms } from '../../adapters/sms.js';
import { sendSmsOrRetry } from '../../adapters/smsRetry.js';
import { db } from '../../config/db.js';
import type { AuthenticatedUser } from '../../middlewares/auth.middleware.js';
import { getEthiopianDate } from '../../utils/ethiopianTime.js';
import { AppError, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { RegisterDriverInput } from './drivers.station.schema.js';

function loadDrivers() {
  return db.orm.public.Driver.include('registeredByOperator', (o) => o.include('assignedStation')).include(
    'vehicles',
    (v) => v.orderBy((x) => x.createdAt.desc()),
  );
}

type DriverRow = Awaited<ReturnType<ReturnType<typeof loadDrivers>['all']>>[number];

function toDriverView(driver: DriverRow, now: Date) {
  const vehicle = driver.vehicles[0];
  const expired = driver.licenseExpiry.getTime() <= now.getTime();
  return {
    id: driver.id,
    name: driver.name,
    phone: driver.phone,
    nationalId: driver.nationalId,
    licenseNo: driver.licenseNo,
    licenseExpiry: getEthiopianDate(driver.licenseExpiry),
    routePermitExpiry: vehicle ? getEthiopianDate(vehicle.permitExpiry) : '',
    plateNo: vehicle?.plateNo ?? '',
    seatCapacity: vehicle?.seatCapacity ?? 0,
    status: !driver.isActive ? 'Suspended' : expired ? 'License Expired' : 'Active',
    stationId: driver.registeredByOperator!.assignedStationId,
    registeredByOperatorId: driver.registeredByOperatorId,
    createdAt: driver.createdAt.toISOString(),
  };
}

export type StationDriverView = ReturnType<typeof toDriverView>;

/** Drivers registered at the user's station, or anywhere in a Regional Manager's region. */
export async function listDrivers(
  user: AuthenticatedUser,
  search?: string,
  status?: string,
): Promise<StationDriverView[]> {
  const now = new Date();
  const q = search?.trim().toLowerCase();
  const rows = await loadDrivers().orderBy((d) => d.createdAt.desc()).all();
  return rows
    .filter(({ registeredByOperator }) =>
      user.role === 'REGIONAL_MANAGER'
        ? registeredByOperator!.assignedStation!.regionId === user.regionId
        : registeredByOperator!.assignedStationId === user.stationId,
    )
    .map((d) => toDriverView(d, now))
    .filter((d) => {
      if (status && status !== 'ALL' && d.status !== status) return false;
      return !q || `${d.name} ${d.nationalId} ${d.plateNo} ${d.licenseNo}`.toLowerCase().includes(q);
    });
}

/** Not limited to one station: a driver also checks in at the other end of their route. */
export async function findDriverByNid(nid: string): Promise<StationDriverView> {
  const driver = await loadDrivers()
    .where((d) => d.nationalId.ilike(nid.trim().replace(/[\\%_]/g, '\\$&')))
    .first();
  if (!driver) {
    throw new AppError(404, 'DRIVER_NOT_FOUND', `No driver found with National ID ${nid}`);
  }
  return toDriverView(driver, new Date());
}

/** Registers the driver and vehicle, and sends the driver a first PIN by SMS. */
export async function registerDriver(input: RegisterDriverInput, operatorId: string): Promise<StationDriverView> {
  const nationalId = input.nationalId.toUpperCase();
  const licenseNo = input.licenseNo.toUpperCase();
  const plateNo = input.plateNo.toUpperCase();
  const pin = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  const passwordHash = await bcrypt.hash(pin, 10);

  const driverId = await db.transaction(async (tx) => {
    const now = new Date();
    const { Driver, Vehicle } = tx.orm.public;
    if (await Driver.where({ nationalId }).first()) {
      throw Errors.conflict('DUPLICATE_NID', `Driver with NID ${nationalId} already exists`);
    }
    if (await Driver.where({ licenseNo }).first()) {
      throw Errors.conflict('DUPLICATE_LICENSE', `Driver with license ${licenseNo} already exists`);
    }
    if (await Driver.where({ phone: input.phone }).first()) {
      throw Errors.conflict('DUPLICATE_PHONE', `Driver with phone ${input.phone} already exists`);
    }
    if (await Vehicle.where({ plateNo }).first()) {
      throw Errors.conflict('DUPLICATE_PLATE', `Vehicle plate ${plateNo} is already registered`);
    }

    const driver = await Driver.create({
      name: input.name,
      phone: input.phone,
      passwordHash,
      nationalId,
      licenseNo,
      licenseExpiry: input.licenseExpiry,
      registeredByOperatorId: operatorId,
      updatedAt: now,
    });
    await Vehicle.create({
      plateNo,
      seatCapacity: input.seatCapacity,
      permitExpiry: input.routePermitExpiry,
      driverId: driver.id,
      updatedAt: now,
    });
    const operator = await tx.orm.public.StationOperator.where({ id: operatorId }).first();
    await logAudit(
      {
        entityType: 'Driver',
        entityId: driver.id,
        action: 'DRIVER_REGISTERED_BY_OPERATOR',
        newValue: {
          stationId: operator!.assignedStationId,
          nationalId,
          name: driver.name,
          plateNo,
          seatCapacity: input.seatCapacity,
        },
        actorId: operatorId,
        actorRole: 'STATION_OPERATOR',
        channel: 'StationOperatorWeb',
      },
      tx,
    );
    return driver.id;
  });

  await sendSmsOrRetry(
    { to: input.phone, message: formatDriverPinSms(pin), lang: 'EN' },
    `driver-registered:${driverId}`,
  );
  return toDriverView((await loadDrivers().where({ id: driverId }).first())!, new Date());
}
