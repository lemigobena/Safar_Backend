import { assertSameStation } from '../../middlewares/stationScope.middleware.js';
import { appendAuditLog, store, type VehicleEntity } from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type { UpdateVehicleCapabilityInput, VehicleListQuery } from './vehicles.station.schema.js';

export function listVehicles(stationId: string, query: VehicleListQuery) {
  const status = query.status ?? 'all';
  const q = query.search?.toLowerCase();

  const items = store.vehicles.filter((v) => {
    if (v.stationId !== stationId) return false;
    if (status !== 'all' && v.capabilityStatus !== status) return false;
    if (!q) return true;
    return (
      v.plateNo.toLowerCase().includes(q) ||
      v.model.toLowerCase().includes(q) ||
      v.driverName.toLowerCase().includes(q)
    );
  });

  return { items, total: items.length };
}

export function updateVehicleCapability(
  vehicleId: string,
  input: UpdateVehicleCapabilityInput,
  stationId: string,
  actorId: string,
  actorRole: string
): VehicleEntity {
  const vehicle = store.vehicles.find((v) => v.id === vehicleId);
  if (!vehicle) {
    throw new AppError(404, 'VEHICLE_NOT_FOUND', `Vehicle ${vehicleId} not found`);
  }

  assertSameStation(stationId, vehicle.stationId, 'vehicle');

  const oldValue = {
    capabilityStatus: vehicle.capabilityStatus,
    lastInspection: vehicle.lastInspection,
    notes: vehicle.notes ?? null,
  };

  vehicle.capabilityStatus = input.capabilityStatus;
  vehicle.lastInspection = new Date().toISOString().slice(0, 10);
  if (input.notes) {
    vehicle.notes = input.notes;
  } else {
    delete vehicle.notes;
  }

  appendAuditLog({
    entityType: 'Vehicle',
    entityId: vehicle.id,
    action:
      input.capabilityStatus === 'suspended'
        ? 'VEHICLE_CAPABILITY_SUSPENDED'
        : 'VEHICLE_CAPABILITY_UPDATED',
    stationId,
    oldValue,
    newValue: {
      capabilityStatus: vehicle.capabilityStatus,
      lastInspection: vehicle.lastInspection,
      notes: vehicle.notes ?? null,
    },
    actorId,
    actorRole,
    channel: 'StationManagerWeb',
  });

  return vehicle;
}

