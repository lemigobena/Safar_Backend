import { db } from '../../config/db.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { toSafeDriver } from '../auth/auth.service.js';
import { getDriverVehicles } from '../vehicles/vehicles.service.js';
import type { DemandQueryInput } from './drivers.schema.js';

const DEMAND_TRIP_EXCLUDED_STATUSES = new Set(['Cancelled', 'Rejected', 'Arrived', 'Departed']);

export interface DemandTimeSlot {
  windowKey: string;
  label: string;
  reservedSeats: number;
  requestedSeats: number;
  totalWaiting: number;
}

export interface DirectionDemandSummary {
  routeId: string | null;
  origin: string;
  originStationName: string;
  destination: string;
  destinationStationName: string;
  officialFareEtb: number | null;
  reservedSeats: number;
  requestedSeats: number;
  totalWaiting: number;
  timeWindows: DemandTimeSlot[];
}

export interface CorridorDemandView {
  corridorKey: string;
  label: string;
  officialFareEtb: number;
  distanceKm: number | null;
  outbound: DirectionDemandSummary;
  returnDirection: DirectionDemandSummary;
  totalWaiting: number;
}

function getDayBoundsUtc(dateStr?: string): { date: string; start: Date; end: Date } {
  const effectiveDate = dateStr ?? new Date().toISOString().slice(0, 10);
  return {
    date: effectiveDate,
    start: new Date(`${effectiveDate}T00:00:00.000Z`),
    end: new Date(`${effectiveDate}T23:59:59.999Z`),
  };
}

function toWindowSlot(date: Date): { key: string; label: string } {
  const hour = date.getUTCHours();
  const bucketStart = Math.floor(hour / 2) * 2;
  const bucketEnd = Math.min(bucketStart + 2, 24);
  const startStr = String(bucketStart).padStart(2, '0');
  const endStr = String(bucketEnd).padStart(2, '0');
  return {
    key: `${startStr}-${endStr}`,
    label: `${startStr}–${endStr}h`,
  };
}

function matchesWindowFilter(date: Date, windowFilter?: string): boolean {
  if (!windowFilter) return true;
  const [startStr, endStr] = windowFilter.split('-');
  const startHour = Number(startStr);
  const endHour = Number(endStr);
  if (!Number.isFinite(startHour) || !Number.isFinite(endHour)) return true;
  const hour = date.getUTCHours();
  return hour >= startHour && hour < endHour;
}

export async function getDriverMe(driverId: string) {
  const now = Date.now();

  const driver = await db.orm.public.Driver.where({ id: driverId })
    .include('registeredByOperator', (op) => op.include('assignedStation'))
    .first();

  if (!driver) {
    throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
  }

  const vehicles = await getDriverVehicles(driverId);
  const isLicenseValid = driver.licenseExpiry.getTime() > now;
  const hasValidVehicle = vehicles.some(
    (v) => v.isPermitValid && v.complianceStatus === 'VERIFIED',
  );

  const complianceErrors: Array<{ code: string; message: string }> = [];
  if (!driver.isActive) {
    complianceErrors.push({
      code: 'DRIVER_INACTIVE',
      message: 'Driver account is currently inactive.',
    });
  }
  if (!isLicenseValid) {
    complianceErrors.push({
      code: 'LICENSE_EXPIRED',
      message: 'Driving license has expired and must be renewed via a Station Operator.',
    });
  }
  if (vehicles.length === 0) {
    complianceErrors.push({
      code: 'NO_REGISTERED_VEHICLE',
      message: 'No vehicle is registered to this driver profile.',
    });
  } else if (!hasValidVehicle) {
    complianceErrors.push({
      code: 'VEHICLE_COMPLIANCE_BLOCKED',
      message:
        'Vehicle operating permit or APR capability check requires Station Operator renewal.',
    });
  }

  const operator = driver.registeredByOperator;
  const station = operator?.assignedStation ?? null;

  return {
    driver: toSafeDriver(driver),
    registeredByOperator: operator
      ? {
          id: operator.id,
          name: operator.name,
          assignedStation: station
            ? {
                id: station.id,
                name: station.name,
                city: station.city,
              }
            : null,
        }
      : null,
    vehicles,
    compliance: {
      isLicenseValid,
      hasValidVehicle,
      canAnnounceTrip: driver.isActive && isLicenseValid && hasValidVehicle,
      aprStatus: driver.isActive && isLicenseValid && hasValidVehicle ? 'APR_READY' : 'BLOCKED',
      complianceErrors,
    },
  };
}

export async function getDriverDemand(query: DemandQueryInput) {
  const now = Date.now();
  const { date, start, end } = getDayBoundsUtc(query.date);

  const routes = await db.orm.public.Route.where({ isActive: true })
    .include('originStation')
    .include('destinationStation')
    .all();

  const routeById = new Map(routes.map((r) => [r.id, r]));
  const routeByPair = new Map(
    routes.map((r) => [`${r.originStationId}->${r.destinationStationId}`, r]),
  );

  let candidateRoutes = routes;
  if (query.routeId) {
    const selected = routeById.get(query.routeId);
    if (!selected) {
      throw Errors.notFound('ROUTE_NOT_FOUND', 'Selected route not found or inactive');
    }
    candidateRoutes = [selected];
  }

  const trips = await db.orm.public.Trip.include('reservations').all();
  const tripRequests = await db.orm.public.TripRequest.all();

  type RouteMetrics = {
    reservedSeats: number;
    requestedSeats: number;
    slots: Map<string, DemandTimeSlot>;
  };

  const metricsByRouteId = new Map<string, RouteMetrics>();

  const ensureRouteMetrics = (routeId: string): RouteMetrics => {
    let entry = metricsByRouteId.get(routeId);
    if (!entry) {
      entry = {
        reservedSeats: 0,
        requestedSeats: 0,
        slots: new Map<string, DemandTimeSlot>(),
      };
      metricsByRouteId.set(routeId, entry);
    }
    return entry;
  };

  const addSlotCount = (
    metrics: RouteMetrics,
    when: Date,
    kind: 'reserved' | 'requested',
    count: number,
  ) => {
    if (count <= 0) return;
    const slotInfo = toWindowSlot(when);
    const existing = metrics.slots.get(slotInfo.key) ?? {
      windowKey: slotInfo.key,
      label: slotInfo.label,
      reservedSeats: 0,
      requestedSeats: 0,
      totalWaiting: 0,
    };
    if (kind === 'reserved') {
      existing.reservedSeats += count;
    } else {
      existing.requestedSeats += count;
    }
    existing.totalWaiting = existing.reservedSeats + existing.requestedSeats;
    metrics.slots.set(slotInfo.key, existing);
  };

  for (const trip of trips) {
    if (DEMAND_TRIP_EXCLUDED_STATUSES.has(trip.status)) continue;
    const depTs = trip.plannedDeparture.getTime();
    if (depTs < start.getTime() || depTs > end.getTime()) continue;
    if (!matchesWindowFilter(trip.plannedDeparture, query.window)) continue;

    let activeSeats = 0;
    for (const res of trip.reservations) {
      const isConfirmed = res.status === 'Confirmed';
      const isValidLock =
        res.status === 'Locked' &&
        res.lockedUntil !== null &&
        res.lockedUntil.getTime() > now;
      if (isConfirmed || isValidLock) {
        activeSeats += 1;
      }
    }

    if (activeSeats > 0) {
      const metrics = ensureRouteMetrics(trip.routeId);
      metrics.reservedSeats += activeSeats;
      addSlotCount(metrics, trip.plannedDeparture, 'reserved', activeSeats);
    }
  }

  for (const req of tripRequests) {
    const reqTs = req.requestedDate.getTime();
    if (reqTs < start.getTime() || reqTs > end.getTime()) continue;
    if (!matchesWindowFilter(req.requestedDate, query.window)) continue;

    const metrics = ensureRouteMetrics(req.routeId);
    metrics.requestedSeats += req.seatsRequested;
    addSlotCount(metrics, req.requestedDate, 'requested', req.seatsRequested);
  }

  const buildDirectionSummary = (
    routeId: string | null,
    originCity: string,
    originStationName: string,
    destCity: string,
    destStationName: string,
    officialFareEtb: number | null,
  ): DirectionDemandSummary => {
    const metrics = routeId ? metricsByRouteId.get(routeId) : undefined;
    const timeWindows = metrics
      ? [...metrics.slots.values()].sort((a, b) => a.windowKey.localeCompare(b.windowKey))
      : [];
    const reservedSeats = metrics?.reservedSeats ?? 0;
    const requestedSeats = metrics?.requestedSeats ?? 0;
    return {
      routeId,
      origin: originCity,
      originStationName,
      destination: destCity,
      destinationStationName: destStationName,
      officialFareEtb,
      reservedSeats,
      requestedSeats,
      totalWaiting: reservedSeats + requestedSeats,
      timeWindows,
    };
  };

  const seenCorridors = new Set<string>();
  const corridors: CorridorDemandView[] = [];

  for (const outboundRoute of candidateRoutes) {
    const originStation = outboundRoute.originStation;
    const destStation = outboundRoute.destinationStation;
    if (!originStation || !destStation) continue;

    const pairIds = [outboundRoute.originStationId, outboundRoute.destinationStationId].sort();
    const corridorKey = `${pairIds[0]}<->${pairIds[1]}`;
    if (!query.routeId && seenCorridors.has(corridorKey)) {
      continue;
    }
    seenCorridors.add(corridorKey);

    const reverseRoute = routeByPair.get(
      `${outboundRoute.destinationStationId}->${outboundRoute.originStationId}`,
    );

    const outboundFare = decimalToNumber(outboundRoute.officialFare);
    const reverseFare = reverseRoute ? decimalToNumber(reverseRoute.officialFare) : outboundFare;

    const outbound = buildDirectionSummary(
      outboundRoute.id,
      originStation.city,
      originStation.name,
      destStation.city,
      destStation.name,
      outboundFare,
    );

    const returnDirection = buildDirectionSummary(
      reverseRoute?.id ?? null,
      destStation.city,
      destStation.name,
      originStation.city,
      originStation.name,
      reverseFare,
    );

    corridors.push({
      corridorKey,
      label: `${originStation.city} ↔ ${destStation.city}`,
      officialFareEtb: outboundFare,
      distanceKm: outboundRoute.distanceKm,
      outbound,
      returnDirection,
      totalWaiting: outbound.totalWaiting + returnDirection.totalWaiting,
    });
  }

  corridors.sort((a, b) => b.totalWaiting - a.totalWaiting);
  const selectedCorridor = corridors[0] ?? null;

  return {
    date,
    window: query.window ?? null,
    readOnly: true as const,
    corridors,
    selectedCorridor,
    isEmpty: corridors.every((c) => c.totalWaiting === 0),
  };
}
