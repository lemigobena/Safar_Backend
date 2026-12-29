import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { assertSameStation } from '../../middlewares/stationScope.middleware.js';
import {
  appendAuditLog,
  store,
  type RouteTariffEntity,
  type StationOperatorEntity,
} from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type {
  ChangeManagerPasswordInput,
  CreateOperatorInput,
  CreateTariffInput,
  OperatorListQuery,
  ResetOperatorPasswordInput,
  UpdateOperatorInput,
  UpdateTariffInput,
} from './station-managers.schema.js';

export interface PublicOperator {
  id: string;
  name: string;
  email: string;
  phone: string;
  assignedStationId: string;
  stationName: string;
  preferredLanguage: 'EN' | 'AM' | 'AO';
  isActive: boolean;
  suspendedReason?: string;
}

function toPublicOperator(op: StationOperatorEntity): PublicOperator {
  return {
    id: op.id,
    name: op.name,
    email: op.email,
    phone: op.phone,
    assignedStationId: op.assignedStationId,
    stationName: op.stationName,
    preferredLanguage: op.preferredLanguage ?? 'EN',
    isActive: op.isActive,
    ...(op.suspendedReason ? { suspendedReason: op.suspendedReason } : {}),
  };
}

export function getStationManagerOverview(stationId: string) {
  const manager = store.stationManagers.find((m) => m.assignedStationId === stationId);

  // Single-pass trip aggregation for low overhead
  let departuresToday = 0;
  let openFlaggedTrips = 0;
  let resolvedFlaggedTrips = 0;
  let escalatedFlaggedTrips = 0;
  let pendingApprovals = 0;
  let dailyRevenueEtb = 0;
  let totalBookedSeats = 0;
  let totalCapacity = 0;

  const flaggedTrips: Array<{
    id: string;
    tripId: string;
    route: string;
    driverName: string;
    plateNo: string;
    departedAt: string;
    resolved: boolean;
    resolutionStatus: 'open' | 'resolved' | 'escalated';
    reason?: string;
  }> = [];

  for (const trip of store.trips) {
    if (trip.stationId !== stationId) continue;
    departuresToday += 1;
    totalBookedSeats += trip.bookedSeats;
    totalCapacity += trip.capacity;
    if (trip.status === 'Announced') pendingApprovals += 1;
    if (trip.settlementStatus === 'Settled') {
      dailyRevenueEtb += trip.bookedSeats * trip.fareEtb;
    }
    if (trip.isFlagged) {
      const resolution = trip.flagResolution ?? 'open';
      if (resolution === 'open') openFlaggedTrips += 1;
      else if (resolution === 'escalated') escalatedFlaggedTrips += 1;
      else resolvedFlaggedTrips += 1;

      flaggedTrips.push({
        id: trip.id,
        tripId: trip.id,
        route: trip.route,
        driverName: trip.driverName,
        plateNo: trip.plateNo,
        departedAt: trip.plannedDeparture,
        resolved: resolution !== 'open',
        resolutionStatus: resolution,
        ...(trip.rejectionReason ? { reason: trip.rejectionReason } : {}),
      });
    }
  }

  let activeOperators = 0;
  let suspendedOperators = 0;
  for (const op of store.operators) {
    if (op.assignedStationId !== stationId || op.isDeleted) continue;
    if (op.isActive) activeOperators += 1;
    else suspendedOperators += 1;
  }

  let passedVehicles = 0;
  let pendingVehicles = 0;
  let suspendedVehicles = 0;
  for (const veh of store.vehicles) {
    if (veh.stationId !== stationId) continue;
    if (veh.capabilityStatus === 'passed') passedVehicles += 1;
    else if (veh.capabilityStatus === 'pending') pendingVehicles += 1;
    else suspendedVehicles += 1;
  }

  const latestReport = store.dailyReports.find((r) => r.stationId === stationId);

  return {
    stationId,
    stationName: manager?.stationName ?? stationId,
    kpis: {
      departuresToday: latestReport?.departures ?? departuresToday,
      tripQueueCount: departuresToday,
      pendingApprovals,
      openFlaggedTrips,
      resolvedFlaggedTrips,
      escalatedFlaggedTrips,
      dailyRevenueEtb: latestReport?.revenueEtb ?? dailyRevenueEtb,
      onTimeRatePct: latestReport?.onTimeRatePct ?? 100,
      occupancyRatePct: totalCapacity > 0 ? Math.round((totalBookedSeats / totalCapacity) * 100) : 0,
      operators: {
        total: activeOperators + suspendedOperators,
        active: activeOperators,
        suspended: suspendedOperators,
      },
      vehicles: {
        total: passedVehicles + pendingVehicles + suspendedVehicles,
        passed: passedVehicles,
        pending: pendingVehicles,
        suspended: suspendedVehicles,
      },
    },
    flaggedTrips,
  };
}

export function listStationOperators(stationId: string, query: OperatorListQuery) {
  const q = query.search?.toLowerCase();
  const status = query.status ?? 'all';

  const items = store.operators
    .filter((op) => {
      if (op.assignedStationId !== stationId || op.isDeleted) return false;
      if (status === 'active' && !op.isActive) return false;
      if (status === 'suspended' && op.isActive) return false;
      if (!q) return true;
      return (
        op.name.toLowerCase().includes(q) ||
        op.email.toLowerCase().includes(q) ||
        op.phone.toLowerCase().includes(q)
      );
    })
    .map(toPublicOperator);

  return { items, total: items.length };
}

export async function createStationOperator(
  input: CreateOperatorInput,
  stationId: string,
  actorId: string
): Promise<PublicOperator> {
  const emailLower = input.email.toLowerCase();
  if (store.operators.some((op) => op.email.toLowerCase() === emailLower)) {
    throw new AppError(409, 'EMAIL_EXISTS', 'An operator with this email already exists');
  }

  const manager = store.stationManagers.find((m) => m.assignedStationId === stationId);
  const passwordHash = await bcrypt.hash(input.password ?? 'safar-dispatch-2026', 8);

  const created: StationOperatorEntity = {
    id: `op-${randomUUID().slice(0, 8)}`,
    name: input.name,
    email: emailLower,
    phone: input.phone,
    passwordHash,
    assignedStationId: stationId,
    stationName: manager?.stationName ?? stationId,
    preferredLanguage: input.preferredLanguage ?? 'EN',
    isActive: true,
  };

  store.operators.unshift(created);

  appendAuditLog({
    entityType: 'StationOperator',
    entityId: created.id,
    action: 'OPERATOR_CREATED',
    stationId,
    oldValue: null,
    newValue: {
      id: created.id,
      name: created.name,
      email: created.email,
      phone: created.phone,
      isActive: created.isActive,
    },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return toPublicOperator(created);
}

export function updateStationOperator(
  operatorId: string,
  input: UpdateOperatorInput,
  stationId: string,
  actorId: string
): PublicOperator {
  const op = store.operators.find((item) => item.id === operatorId && !item.isDeleted);
  if (!op) {
    throw new AppError(404, 'OPERATOR_NOT_FOUND', `Operator ${operatorId} not found`);
  }

  assertSameStation(stationId, op.assignedStationId, 'station operator');

  const oldValue = {
    name: op.name,
    phone: op.phone,
    preferredLanguage: op.preferredLanguage ?? 'EN',
    isActive: op.isActive,
    suspendedReason: op.suspendedReason ?? null,
  };

  if (input.name !== undefined) op.name = input.name;
  if (input.phone !== undefined) op.phone = input.phone;
  if (input.preferredLanguage !== undefined) op.preferredLanguage = input.preferredLanguage;

  let action = 'OPERATOR_UPDATED';
  if (input.isActive !== undefined && input.isActive !== op.isActive) {
    op.isActive = input.isActive;
    if (input.isActive) {
      delete op.suspendedReason;
      action = 'OPERATOR_REACTIVATED';
    } else {
      op.suspendedReason = input.suspendedReason || 'Suspended by Station Manager';
      action = 'OPERATOR_SUSPENDED';
    }
  } else if (input.suspendedReason !== undefined && !op.isActive) {
    op.suspendedReason = input.suspendedReason;
  }

  appendAuditLog({
    entityType: 'StationOperator',
    entityId: op.id,
    action,
    stationId,
    oldValue,
    newValue: {
      name: op.name,
      phone: op.phone,
      preferredLanguage: op.preferredLanguage ?? 'EN',
      isActive: op.isActive,
      suspendedReason: op.suspendedReason ?? null,
    },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return toPublicOperator(op);
}

export async function resetStationOperatorPassword(
  operatorId: string,
  input: ResetOperatorPasswordInput,
  stationId: string,
  actorId: string
): Promise<{ id: string; resetAt: string }> {
  const op = store.operators.find((item) => item.id === operatorId && !item.isDeleted);
  if (!op) {
    throw new AppError(404, 'OPERATOR_NOT_FOUND', `Operator ${operatorId} not found`);
  }

  assertSameStation(stationId, op.assignedStationId, 'station operator');

  op.passwordHash = await bcrypt.hash(input.newPassword, 8);
  const resetAt = new Date().toISOString();

  appendAuditLog({
    entityType: 'StationOperator',
    entityId: op.id,
    action: 'OPERATOR_PASSWORD_RESET',
    stationId,
    oldValue: null,
    newValue: { email: op.email, resetAt },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return { id: op.id, resetAt };
}

export function removeStationOperator(
  operatorId: string,
  stationId: string,
  actorId: string
): { id: string; removed: true } {
  const op = store.operators.find((item) => item.id === operatorId && !item.isDeleted);
  if (!op) {
    throw new AppError(404, 'OPERATOR_NOT_FOUND', `Operator ${operatorId} not found`);
  }

  assertSameStation(stationId, op.assignedStationId, 'station operator');

  op.isActive = false;
  op.isDeleted = true;
  op.suspendedReason = 'Removed by Station Manager';

  appendAuditLog({
    entityType: 'StationOperator',
    entityId: op.id,
    action: 'OPERATOR_REMOVED',
    stationId,
    oldValue: { name: op.name, email: op.email, isActive: true },
    newValue: { isActive: false, isDeleted: true },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return { id: op.id, removed: true };
}

export function listStationAuditLogs(stationId: string) {
  const items = store.auditLogs
    .filter((entry) => entry.stationId === stationId)
    .slice()
    .reverse();
  return { items, total: items.length };
}

export function listStationTariffs(stationId: string) {
  const items = store.tariffs.filter((item) => item.stationId === stationId);
  return { items, total: items.length };
}

export function createStationTariff(
  input: CreateTariffInput,
  stationId: string,
  actorId: string,
  actorName?: string,
): RouteTariffEntity {
  const destClean = input.destination.trim();
  const destLower = destClean.toLowerCase();

  if (
    store.tariffs.some(
      (item) => item.stationId === stationId && item.destination.toLowerCase() === destLower,
    )
  ) {
    throw new AppError(409, 'TARIFF_EXISTS', `A tariff for ${destClean} already exists at this station`);
  }

  const manager = store.stationManagers.find((m) => m.assignedStationId === stationId);
  const rawOrigin = manager?.stationName ?? stationId;
  const origin =
    (rawOrigin.split('—')[0] ?? rawOrigin)
      .replace(/\s*Main Terminal$/i, '')
      .replace(/\s*Terminal$/i, '')
      .trim() || rawOrigin;
  const shortOrigin = origin.replace(/\s+Ababa$/i, '');
  const nowIso = new Date().toISOString();
  const created: RouteTariffEntity = {
    id: `rte-${randomUUID().slice(0, 8)}`,
    stationId,
    origin,
    destination: destClean,
    routeName: `${shortOrigin}–${destClean}`,
    stops: input.stops,
    officialFareEtb: Math.round(input.officialFareEtb * 100) / 100,
    isActive: true,
    lastUpdatedAt: nowIso,
    updatedByName: actorName || manager?.name || 'Station Manager',
  };

  store.tariffs.unshift(created);

  appendAuditLog({
    entityType: 'Route',
    entityId: created.id,
    action: 'TARIFF_CREATED',
    stationId,
    oldValue: null,
    newValue: {
      origin: created.origin,
      destination: created.destination,
      stops: created.stops,
      officialFareEtb: created.officialFareEtb,
      updatedByName: created.updatedByName,
      ...(input.reason ? { reason: input.reason } : {}),
    },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return created;
}

export async function changeStationManagerPassword(
  input: ChangeManagerPasswordInput,
  stationId: string,
  actorId: string,
): Promise<{ id: string; updatedAt: string }> {
  const manager = store.stationManagers.find(
    (m) => m.id === actorId && m.assignedStationId === stationId,
  );
  if (!manager) {
    throw new AppError(404, 'MANAGER_NOT_FOUND', 'Station manager account not found');
  }

  const valid = await bcrypt.compare(input.currentPassword, manager.passwordHash);
  if (!valid) {
    throw new AppError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
  }

  manager.passwordHash = await bcrypt.hash(input.newPassword, 8);
  const updatedAt = new Date().toISOString();

  appendAuditLog({
    entityType: 'StationManager',
    entityId: manager.id,
    action: 'MANAGER_PASSWORD_CHANGED',
    stationId,
    oldValue: null,
    newValue: { email: manager.email, updatedAt },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return { id: manager.id, updatedAt };
}

export function updateStationTariff(
  tariffId: string,
  input: UpdateTariffInput,
  stationId: string,
  actorId: string,
  actorName?: string,
) {
  const tariff = store.tariffs.find((item) => item.id === tariffId);
  if (!tariff) {
    throw new AppError(404, 'TARIFF_NOT_FOUND', `Route tariff ${tariffId} not found`);
  }

  assertSameStation(stationId, tariff.stationId, 'route tariff');

  const oldValue = {
    officialFareEtb: tariff.officialFareEtb,
    stops: tariff.stops,
    isActive: tariff.isActive,
    lastUpdatedAt: tariff.lastUpdatedAt,
    updatedByName: tariff.updatedByName,
  };

  let action = 'TARIFF_UPDATED';
  if (input.officialFareEtb !== undefined) {
    const nextFare = Math.round(input.officialFareEtb * 100) / 100;
    tariff.officialFareEtb = nextFare;
    for (const trip of store.trips) {
      if (trip.stationId === stationId && trip.routeId === tariff.id) {
        trip.fareEtb = nextFare;
      }
    }
  }
  if (input.stops !== undefined) tariff.stops = input.stops;
  if (input.isActive !== undefined && input.isActive !== tariff.isActive) {
    tariff.isActive = input.isActive;
    action = input.isActive ? 'TARIFF_REACTIVATED' : 'TARIFF_DEACTIVATED';
  }

  tariff.lastUpdatedAt = new Date().toISOString();
  const manager = store.stationManagers.find((m) => m.id === actorId);
  tariff.updatedByName = actorName || manager?.name || 'Station Manager';

  appendAuditLog({
    entityType: 'Route',
    entityId: tariff.id,
    action,
    stationId,
    oldValue,
    newValue: {
      officialFareEtb: tariff.officialFareEtb,
      stops: tariff.stops,
      isActive: tariff.isActive,
      lastUpdatedAt: tariff.lastUpdatedAt,
      updatedByName: tariff.updatedByName,
      ...(input.reason ? { reason: input.reason } : {}),
    },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return tariff;
}

