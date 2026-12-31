import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import type { AuthenticatedUser } from '../../middlewares/auth.middleware.js';
import { assertSameStation } from '../../middlewares/stationScope.middleware.js';
import { type RouteTariffEntity, stationTariffs, store } from '../../store/memoryStore.js';
import { getEthiopianDate } from '../../utils/ethiopianTime.js';
import type { LanguageCode } from '../../utils/jwt.js';
import { AppError, Errors, normalizeEthiopianPhone } from '../../utils/response.js';
import { loadFlaggedTrips } from '../approvals/approvals.service.js';
import { type DbExecutor, logAudit } from '../audit/audit.service.js';
import { getStationReport } from '../reports/reports.service.js';
import {
  bookingsOf,
  flagReason,
  latestFlag,
  loadTripsOfDay,
  routeLabel,
  timeLabel,
} from '../station-operators/stationTrip.js';
import { loadStationVehicles } from '../vehicles/vehicles.station.service.js';
import type {
  ChangeManagerPasswordInput,
  CreateOperatorInput,
  CreateTariffInput,
  OperatorListQuery,
  ResetOperatorPasswordInput,
  UpdateOperatorInput,
  UpdateTariffInput,
} from './station-managers.schema.js';

const MAX_AUDIT_ENTRIES = 500;

export interface PublicOperator {
  id: string;
  name: string;
  email: string;
  phone: string;
  assignedStationId: string;
  stationName: string;
  preferredLanguage: LanguageCode;
  isActive: boolean;
  suspendedReason?: string;
}

interface OperatorRecord {
  id: string;
  name: string;
  email: string;
  phone: string;
  assignedStationId: string;
  preferredLang: LanguageCode;
  isActive: boolean;
  suspendedReason: string | null;
}

function toPublicOperator(op: OperatorRecord, stationName: string): PublicOperator {
  return {
    id: op.id,
    name: op.name,
    email: op.email,
    phone: op.phone,
    assignedStationId: op.assignedStationId,
    stationName,
    preferredLanguage: op.preferredLang,
    isActive: op.isActive,
    ...(op.suspendedReason ? { suspendedReason: op.suspendedReason } : {}),
  };
}

async function getStation(stationId: string) {
  const station = await db.orm.public.Station.where({ id: stationId }).first();
  if (!station) throw Errors.notFound('STATION_NOT_FOUND', 'Station not found');
  return station;
}

function logManagerAction(
  entry: {
    entityType: string;
    entityId: string;
    action: string;
    stationId: string;
    oldValue: Record<string, unknown> | null;
    newValue: Record<string, unknown>;
    actorId: string;
  },
  executor?: DbExecutor,
): Promise<void> {
  const { stationId, ...rest } = entry;
  return logAudit(
    {
      ...rest,
      newValue: { stationId, ...entry.newValue },
      actorRole: 'STATION_MANAGER',
      channel: 'StationManagerWeb',
    },
    executor,
  );
}

export async function getStationManagerOverview(stationId: string) {
  const now = new Date();
  const today = getEthiopianDate(now);
  const [station, trips, flagged, report, operators, vehicles] = await Promise.all([
    getStation(stationId),
    loadTripsOfDay(stationId, now),
    loadFlaggedTrips(stationId),
    getStationReport(stationId, { from: today, to: today }),
    db.orm.public.StationOperator.where({ assignedStationId: stationId, isDeleted: false }).all(),
    loadStationVehicles(stationId),
  ]);

  const flaggedTrips = flagged.map((trip) => {
    const resolutionStatus = latestFlag(trip.flags)?.status ?? 'open';
    const reason = flagReason(trip);
    return {
      id: trip.id,
      tripId: trip.id,
      route: routeLabel(trip.route!),
      driverName: trip.driver.name,
      plateNo: trip.vehicle.plateNo,
      departedAt: timeLabel(trip.actualDeparture ?? trip.plannedDeparture, now),
      resolved: resolutionStatus !== 'open',
      resolutionStatus,
      ...(reason ? { reason } : {}),
    };
  });
  const flagCount = (status: string) => flaggedTrips.filter((f) => f.resolutionStatus === status).length;
  const vehicleCount = (status: string) => vehicles.filter((v) => v.capabilityStatus === status).length;
  const active = operators.filter((op) => op.isActive).length;
  const capacity = trips.reduce((sum, t) => sum + t.vehicle.seatCapacity, 0);
  const booked = trips.reduce((sum, t) => sum + bookingsOf(t).total, 0);

  return {
    stationId,
    stationName: station.name,
    kpis: {
      departuresToday: report.totals.departures,
      tripQueueCount: trips.length,
      pendingApprovals: trips.filter((t) => t.status === 'Announced').length,
      openFlaggedTrips: flagCount('open'),
      resolvedFlaggedTrips: flagCount('resolved'),
      escalatedFlaggedTrips: flagCount('escalated'),
      dailyRevenueEtb: report.totals.revenueEtb,
      onTimeRatePct: report.totals.departures > 0 ? report.totals.onTimeRatePct : 100,
      occupancyRatePct: capacity > 0 ? Math.round((booked / capacity) * 100) : 0,
      operators: { total: operators.length, active, suspended: operators.length - active },
      vehicles: {
        total: vehicles.length,
        passed: vehicleCount('passed'),
        pending: vehicleCount('pending'),
        suspended: vehicleCount('suspended'),
      },
    },
    flaggedTrips,
  };
}

export async function listStationOperators(stationId: string, query: OperatorListQuery) {
  const [station, operators] = await Promise.all([
    getStation(stationId),
    db.orm.public.StationOperator.where({ assignedStationId: stationId, isDeleted: false })
      .orderBy((op) => op.createdAt.desc())
      .all(),
  ]);
  const q = query.search?.toLowerCase();
  const items = operators
    .filter((op) => {
      if (query.status === 'active' && !op.isActive) return false;
      if (query.status === 'suspended' && op.isActive) return false;
      return !q || `${op.name}\n${op.email}\n${op.phone}`.toLowerCase().includes(q);
    })
    .map((op) => toPublicOperator(op, station.name));
  return { items, total: items.length };
}

async function assertPhoneIsFree(executor: DbExecutor, phone: string, exceptId?: string): Promise<void> {
  const owner = await executor.orm.public.StationOperator.where({ phone }).first();
  if (owner && owner.id !== exceptId) {
    throw Errors.conflict('PHONE_EXISTS', 'An operator with this phone number already exists');
  }
}

export async function createStationOperator(
  input: CreateOperatorInput,
  stationId: string,
  actorId: string,
): Promise<PublicOperator> {
  const station = await getStation(stationId);
  const email = input.email.toLowerCase();
  const phone = normalizeEthiopianPhone(input.phone);
  const passwordHash = await bcrypt.hash(input.password ?? 'safar-dispatch-2026', 10);

  return db.transaction(async (tx) => {
    if (await tx.orm.public.StationOperator.where({ email }).first()) {
      throw Errors.conflict('EMAIL_EXISTS', 'An operator with this email already exists');
    }
    await assertPhoneIsFree(tx, phone);
    const created = await tx.orm.public.StationOperator.create({
      name: input.name,
      email,
      phone,
      passwordHash,
      preferredLang: input.preferredLanguage ?? 'EN',
      assignedStationId: stationId,
      registeredByManagerId: actorId,
      updatedAt: new Date(),
    });
    await logManagerAction(
      {
        entityType: 'StationOperator',
        entityId: created.id,
        action: 'OPERATOR_CREATED',
        stationId,
        oldValue: null,
        newValue: { id: created.id, name: created.name, email, phone, isActive: true },
        actorId,
      },
      tx,
    );
    return toPublicOperator(created, station.name);
  });
}

async function findOwnOperator(operatorId: string, stationId: string) {
  const op = await db.orm.public.StationOperator.where({ id: operatorId, isDeleted: false }).first();
  if (!op) {
    throw Errors.notFound('OPERATOR_NOT_FOUND', `Operator ${operatorId} not found`);
  }
  assertSameStation(stationId, op.assignedStationId, 'station operator');
  return op;
}

export async function updateStationOperator(
  operatorId: string,
  input: UpdateOperatorInput,
  stationId: string,
  actorId: string,
): Promise<PublicOperator> {
  const [station, op] = await Promise.all([getStation(stationId), findOwnOperator(operatorId, stationId)]);
  const isActive = input.isActive ?? op.isActive;
  const next = {
    name: input.name ?? op.name,
    phone: input.phone ? normalizeEthiopianPhone(input.phone) : op.phone,
    preferredLang: input.preferredLanguage ?? op.preferredLang,
    isActive,
    suspendedReason: isActive
      ? null
      : input.suspendedReason || op.suspendedReason || 'Suspended by Station Manager',
  };
  const action =
    isActive === op.isActive ? 'OPERATOR_UPDATED' : isActive ? 'OPERATOR_REACTIVATED' : 'OPERATOR_SUSPENDED';
  const audited = (o: Omit<OperatorRecord, 'id' | 'email' | 'assignedStationId'>) => ({
    name: o.name,
    phone: o.phone,
    preferredLanguage: o.preferredLang,
    isActive: o.isActive,
    suspendedReason: o.suspendedReason,
  });

  await db.transaction(async (tx) => {
    await assertPhoneIsFree(tx, next.phone, op.id);
    await tx.orm.public.StationOperator.where({ id: op.id }).update({ ...next, updatedAt: new Date() });
    await logManagerAction(
      {
        entityType: 'StationOperator',
        entityId: op.id,
        action,
        stationId,
        oldValue: audited(op),
        newValue: audited(next),
        actorId,
      },
      tx,
    );
  });
  return toPublicOperator({ ...op, ...next }, station.name);
}

export async function resetStationOperatorPassword(
  operatorId: string,
  input: ResetOperatorPasswordInput,
  stationId: string,
  actorId: string,
): Promise<{ id: string; resetAt: string }> {
  const op = await findOwnOperator(operatorId, stationId);
  const passwordHash = await bcrypt.hash(input.newPassword, 10);
  const now = new Date();
  const resetAt = now.toISOString();
  await db.transaction(async (tx) => {
    await tx.orm.public.StationOperator.where({ id: op.id }).update({
      passwordHash,
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });
    await logManagerAction(
      {
        entityType: 'StationOperator',
        entityId: op.id,
        action: 'OPERATOR_PASSWORD_RESET',
        stationId,
        oldValue: null,
        newValue: { email: op.email, resetAt },
        actorId,
      },
      tx,
    );
  });
  return { id: op.id, resetAt };
}

export async function removeStationOperator(
  operatorId: string,
  stationId: string,
  actorId: string,
): Promise<{ id: string; removed: true }> {
  const op = await findOwnOperator(operatorId, stationId);
  await db.transaction(async (tx) => {
    await tx.orm.public.StationOperator.where({ id: op.id }).update({
      isActive: false,
      isDeleted: true,
      suspendedReason: 'Removed by Station Manager',
      updatedAt: new Date(),
    });
    await logManagerAction(
      {
        entityType: 'StationOperator',
        entityId: op.id,
        action: 'OPERATOR_REMOVED',
        stationId,
        oldValue: { name: op.name, email: op.email, isActive: op.isActive },
        newValue: { isActive: false, isDeleted: true },
        actorId,
      },
      tx,
    );
  });
  return { id: op.id, removed: true };
}

/** What the station's own staff did there, newest first. */
export async function listStationAuditLogs(stationId: string) {
  const [managers, operators] = await Promise.all([
    db.orm.public.StationManager.where({ stationId }).all(),
    db.orm.public.StationOperator.where({ assignedStationId: stationId }).all(),
  ]);
  const staff = [...managers, ...operators].map((p) => p.id);
  if (staff.length === 0) return { items: [], total: 0 };
  const rows = await db.orm.public.AuditLog.where((a) => a.actorId.in(staff))
    .orderBy((a) => a.id.desc())
    .limit(MAX_AUDIT_ENTRIES)
    .all();
  const items = rows
    .filter((row) => (row.newValue as { stationId?: unknown } | null)?.stationId === stationId)
    .map((row) => ({ ...row, id: row.id.toString(), stationId, createdAt: row.createdAt.toISOString() }));
  return { items, total: items.length };
}

export async function changeStationManagerPassword(
  input: ChangeManagerPasswordInput,
  stationId: string,
  actorId: string,
): Promise<{ id: string; updatedAt: string }> {
  const manager = await db.orm.public.StationManager.where({ id: actorId, stationId }).first();
  if (!manager) {
    throw new AppError(404, 'MANAGER_NOT_FOUND', 'Station manager account not found');
  }
  if (!(await bcrypt.compare(input.currentPassword, manager.passwordHash))) {
    throw new AppError(401, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
  }

  const passwordHash = await bcrypt.hash(input.newPassword, 10);
  const now = new Date();
  const updatedAt = now.toISOString();
  await db.transaction(async (tx) => {
    await tx.orm.public.StationManager.where({ id: manager.id }).update({ passwordHash, updatedAt: now });
    await logManagerAction(
      {
        entityType: 'StationManager',
        entityId: manager.id,
        action: 'MANAGER_PASSWORD_CHANGED',
        stationId,
        oldValue: null,
        newValue: { email: manager.email, updatedAt },
        actorId,
      },
      tx,
    );
  });
  return { id: manager.id, updatedAt };
}

// Fares still live in memory: they restart with the server and do not change ticket prices yet.
export async function listStationTariffs(stationId: string) {
  const items = stationTariffs(await getStation(stationId));
  return { items, total: items.length };
}

export async function createStationTariff(
  input: CreateTariffInput,
  manager: AuthenticatedUser,
): Promise<RouteTariffEntity> {
  const station = await getStation(manager.stationId!);
  const destClean = input.destination.trim();
  const destLower = destClean.toLowerCase();

  if (stationTariffs(station).some((item) => item.destination.toLowerCase() === destLower)) {
    throw new AppError(409, 'TARIFF_EXISTS', `A tariff for ${destClean} already exists at this station`);
  }

  const origin = station.city;
  const shortOrigin = origin.replace(/\s+Ababa$/i, '');
  const nowIso = new Date().toISOString();
  const created: RouteTariffEntity = {
    id: `rte-${randomUUID().slice(0, 8)}`,
    stationId: station.id,
    origin,
    destination: destClean,
    routeName: `${shortOrigin}–${destClean}`,
    stops: input.stops,
    officialFareEtb: Math.round(input.officialFareEtb * 100) / 100,
    isActive: true,
    lastUpdatedAt: nowIso,
    updatedByName: manager.name,
  };

  store.tariffs.unshift(created);

  await logManagerAction({
    entityType: 'Route',
    entityId: created.id,
    action: 'TARIFF_CREATED',
    stationId: station.id,
    oldValue: null,
    newValue: {
      origin: created.origin,
      destination: created.destination,
      stops: created.stops,
      officialFareEtb: created.officialFareEtb,
      updatedByName: created.updatedByName,
      ...(input.reason ? { reason: input.reason } : {}),
    },
    actorId: manager.id,
  });

  return created;
}

export async function updateStationTariff(
  tariffId: string,
  input: UpdateTariffInput,
  manager: AuthenticatedUser,
): Promise<RouteTariffEntity> {
  const station = await getStation(manager.stationId!);
  stationTariffs(station);
  const tariff = store.tariffs.find((item) => item.id === tariffId);
  if (!tariff) {
    throw new AppError(404, 'TARIFF_NOT_FOUND', `Route tariff ${tariffId} not found`);
  }

  assertSameStation(station.id, tariff.stationId, 'route tariff');

  const oldValue = {
    officialFareEtb: tariff.officialFareEtb,
    stops: tariff.stops,
    isActive: tariff.isActive,
    lastUpdatedAt: tariff.lastUpdatedAt,
    updatedByName: tariff.updatedByName,
  };

  let action = 'TARIFF_UPDATED';
  if (input.officialFareEtb !== undefined) {
    tariff.officialFareEtb = Math.round(input.officialFareEtb * 100) / 100;
  }
  if (input.stops !== undefined) tariff.stops = input.stops;
  if (input.isActive !== undefined && input.isActive !== tariff.isActive) {
    tariff.isActive = input.isActive;
    action = input.isActive ? 'TARIFF_REACTIVATED' : 'TARIFF_DEACTIVATED';
  }

  tariff.lastUpdatedAt = new Date().toISOString();
  tariff.updatedByName = manager.name;

  await logManagerAction({
    entityType: 'Route',
    entityId: tariff.id,
    action,
    stationId: station.id,
    oldValue,
    newValue: {
      officialFareEtb: tariff.officialFareEtb,
      stops: tariff.stops,
      isActive: tariff.isActive,
      lastUpdatedAt: tariff.lastUpdatedAt,
      updatedByName: tariff.updatedByName,
      ...(input.reason ? { reason: input.reason } : {}),
    },
    actorId: manager.id,
  });

  return tariff;
}

