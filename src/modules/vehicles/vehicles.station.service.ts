import { db } from '../../config/db.js';
import { assertSameStation } from '../../middlewares/stationScope.middleware.js';
import { getEthiopianDate } from '../../utils/ethiopianTime.js';
import { AppError } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { UpdateVehicleCapabilityInput, VehicleListQuery } from './vehicles.station.schema.js';

const MODELS = {
  MinibusStandard: 'Minibus',
  MinibusHighRoof: 'Minibus (high roof)',
  MinibusCoaster: 'Coaster',
  Bus: 'Bus',
  Car: 'Car',
};

function loadVehicles() {
  return db.orm.public.Vehicle.include('driver', (d) => d.include('registeredByOperator'));
}

type VehicleRow = Awaited<ReturnType<ReturnType<typeof loadVehicles>['all']>>[number];

/** A vehicle belongs to the station whose operator registered its driver. */
function stationOf(vehicle: VehicleRow): string {
  return vehicle.driver!.registeredByOperator.assignedStationId;
}

function toVehicleView(vehicle: VehicleRow) {
  const notes = vehicle.capabilityStatus === 'suspended' ? vehicle.suspensionReason : vehicle.inspectionNotes;
  return {
    id: vehicle.id,
    stationId: stationOf(vehicle),
    plateNo: vehicle.plateNo,
    model: vehicle.vehicleType ? MODELS[vehicle.vehicleType] : vehicle.seatCapacity > 30 ? 'Bus' : 'Minibus',
    capacity: vehicle.seatCapacity,
    driverId: vehicle.driverId,
    driverName: vehicle.driver!.name,
    capabilityStatus: vehicle.capabilityStatus,
    lastInspection: vehicle.lastInspectionAt ? getEthiopianDate(vehicle.lastInspectionAt) : '',
    ...(notes ? { notes } : {}),
  };
}

export async function loadStationVehicles(stationId: string) {
  const rows = await loadVehicles().orderBy((v) => v.plateNo.asc()).all();
  return rows.filter((v) => stationOf(v) === stationId).map(toVehicleView);
}

export async function listVehicles(stationId: string, query: VehicleListQuery) {
  const q = query.search?.toLowerCase();
  const items = (await loadStationVehicles(stationId)).filter((v) => {
    if (query.status && query.status !== 'all' && v.capabilityStatus !== query.status) return false;
    return !q || `${v.plateNo}\n${v.model}\n${v.driverName}`.toLowerCase().includes(q);
  });
  return { items, total: items.length };
}

export async function updateVehicleCapability(
  vehicleId: string,
  input: UpdateVehicleCapabilityInput,
  stationId: string,
  actorId: string,
) {
  const vehicle = await loadVehicles().where({ id: vehicleId }).first();
  if (!vehicle) {
    throw new AppError(404, 'VEHICLE_NOT_FOUND', `Vehicle ${vehicleId} not found`);
  }
  assertSameStation(stationId, stationOf(vehicle), 'vehicle');

  const now = new Date();
  const suspended = input.capabilityStatus === 'suspended';
  const change = {
    capabilityStatus: input.capabilityStatus,
    lastInspectionAt: now,
    suspensionReason: suspended ? (input.notes ?? null) : null,
    inspectionNotes: suspended ? null : input.notes || null,
    updatedAt: now,
  };
  const before = toVehicleView(vehicle);
  const after = toVehicleView({ ...vehicle, ...change });

  await db.transaction(async (tx) => {
    await tx.orm.public.Vehicle.where({ id: vehicleId }).update(change);
    const audited = (v: typeof before) => ({
      stationId,
      capabilityStatus: v.capabilityStatus,
      lastInspection: v.lastInspection,
      notes: v.notes ?? null,
    });
    await logAudit(
      {
        entityType: 'Vehicle',
        entityId: vehicleId,
        action: suspended ? 'VEHICLE_CAPABILITY_SUSPENDED' : 'VEHICLE_CAPABILITY_UPDATED',
        oldValue: audited(before),
        newValue: audited(after),
        actorId,
        actorRole: 'STATION_MANAGER',
        channel: 'StationManagerWeb',
      },
      tx,
    );
  });
  return after;
}
