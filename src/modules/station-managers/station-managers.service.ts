import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { assertSameStation } from '../../middlewares/stationScope.middleware.js';
import {
  appendAuditLog,
  store,
  type StationOperatorEntity,
} from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type {
  CreateOperatorInput,
  OperatorListQuery,
  UpdateOperatorInput,
} from './station-managers.schema.js';

export interface PublicOperator {
  id: string;
  name: string;
  email: string;
  phone: string;
  assignedStationId: string;
  stationName: string;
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
    if (op.assignedStationId !== stationId) continue;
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
      if (op.assignedStationId !== stationId) return false;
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
  const op = store.operators.find((item) => item.id === operatorId);
  if (!op) {
    throw new AppError(404, 'OPERATOR_NOT_FOUND', `Operator ${operatorId} not found`);
  }

  assertSameStation(stationId, op.assignedStationId, 'station operator');

  const oldValue = {
    name: op.name,
    phone: op.phone,
    isActive: op.isActive,
    suspendedReason: op.suspendedReason ?? null,
  };

  if (input.name !== undefined) op.name = input.name;
  if (input.phone !== undefined) op.phone = input.phone;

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
      isActive: op.isActive,
      suspendedReason: op.suspendedReason ?? null,
    },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return toPublicOperator(op);
}

export function listStationAuditLogs(stationId: string) {
  const items = store.auditLogs
    .filter((entry) => entry.stationId === stationId)
    .slice()
    .reverse();
  return { items, total: items.length };
}

