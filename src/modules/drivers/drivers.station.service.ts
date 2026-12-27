import { randomUUID } from 'node:crypto';
import { appendAuditLog, store, type DriverEntity } from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type { RegisterDriverInput } from './drivers.station.schema.js';

export function listDrivers(search?: string, status?: string): DriverEntity[] {
  const q = search?.trim().toLowerCase();
  return store.drivers.filter((d) => {
    if (status && status !== 'ALL' && d.status !== status) return false;
    if (q) {
      return `${d.name} ${d.nationalId} ${d.plateNo} ${d.licenseNo}`.toLowerCase().includes(q);
    }
    return true;
  });
}

export function findDriverByNid(nid: string): DriverEntity {
  const normalized = nid.trim().toLowerCase();
  const driver = store.drivers.find((d) => d.nationalId.toLowerCase() === normalized);
  if (!driver) {
    throw new AppError(404, 'DRIVER_NOT_FOUND', `No driver found with National ID ${nid}`);
  }
  return driver;
}

export function registerDriver(input: RegisterDriverInput, operatorId: string): DriverEntity {
  const duplicateNid = store.drivers.find(
    (d) => d.nationalId.toLowerCase() === input.nationalId.toLowerCase()
  );
  if (duplicateNid) {
    throw new AppError(409, 'DUPLICATE_NID', `Driver with NID ${input.nationalId} already exists`);
  }

  const duplicatePlate = store.drivers.find(
    (d) => d.plateNo.toLowerCase() === input.plateNo.toLowerCase()
  );
  if (duplicatePlate) {
    throw new AppError(409, 'DUPLICATE_PLATE', `Vehicle plate ${input.plateNo} is already registered`);
  }

  const driver: DriverEntity = {
    id: randomUUID(),
    ...input,
    status: 'Active',
    registeredByOperatorId: operatorId,
    createdAt: new Date().toISOString(),
  };

  store.drivers.unshift(driver);

  appendAuditLog({
    entityType: 'Driver',
    entityId: driver.id,
    action: 'DRIVER_REGISTERED_BY_OPERATOR',
    oldValue: null,
    newValue: {
      nationalId: driver.nationalId,
      name: driver.name,
      plateNo: driver.plateNo,
      seatCapacity: driver.seatCapacity,
    },
    actorId: operatorId,
    actorRole: 'STATION_OPERATOR',
    channel: 'StationOperatorWeb',
  });

  return driver;
}
