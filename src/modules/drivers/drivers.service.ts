import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import type { Models } from '../../generated/prisma/contract.d.js';
import {
  getEthiopianDate,
  getEthiopianDayBounds,
  getEthiopianHour,
  getEthiopianWindowSlot,
} from '../../utils/ethiopianTime.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { calculateTripDurationMs } from '../../utils/tripDuration.js';
import { toSafeDriver } from '../auth/auth.service.js';
import { getDriverVehicles } from '../vehicles/vehicles.service.js';
import { getDriverRoutes } from './assignedRoute.js';
import type { DemandQueryInput } from './drivers.schema.js';

const DEMAND_TRIP_INCLUDED_STATUSES: readonly Models.public_Trip['status'][] = [
  'Announced',
  'Boarding',
  'Approved',
  'Delayed',
];

const DEMAND_RESERVATION_STATUSES: readonly Models.public_Reservation['status'][] = [
  'Confirmed',
  'Locked',
];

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
  estimatedDurationMinutes: number;
  outbound: DirectionDemandSummary;
  returnDirection: DirectionDemandSummary;
  totalWaiting: number;
}

function getDemandDayBounds(
  dateStr?: string,
  now: Date = new Date(),
): { date: string; start: Date; end: Date } {
  const effectiveDate = dateStr ?? getEthiopianDate(now);
  return getEthiopianDayBounds(effectiveDate);
}

function toWindowSlot(date: Date): { key: string; label: string } {
  return getEthiopianWindowSlot(date);
}

function matchesWindowFilter(date: Date, windowFilter?: string): boolean {
  if (!windowFilter) return true;
  const [startStr, endStr] = windowFilter.split('-');
  const startHour = Number(startStr);
  const endHour = Number(endStr);
  if (!Number.isFinite(startHour) || !Number.isFinite(endHour)) return true;
  const hour = getEthiopianHour(date);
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

  const [vehicles, routes] = await Promise.all([
    getDriverVehicles(driverId),
    getDriverRoutes(driverId),
  ]);
  const assignedRoute = routes[0] ?? null;
  const isLicenseValid = driver.licenseExpiry.getTime() > now;
  const hasValidVehicle = vehicles.some((v) => v.isPermitValid);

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
  if (!assignedRoute) {
    complianceErrors.push({
      code: 'ROUTE_NOT_ASSIGNED',
      message: 'No active route is registered for this driver. Visit a Station Operator.',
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
      message: 'Vehicle operating permit has expired and requires Station Operator renewal.',
    });
  }

  const canAnnounceTrip =
    driver.isActive && isLicenseValid && hasValidVehicle && assignedRoute !== null;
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
    assignedRoute: assignedRoute
      ? {
          id: assignedRoute.id,
          origin: assignedRoute.originStation?.city ?? '',
          originStationName: assignedRoute.originStation?.name ?? '',
          destination: assignedRoute.destinationStation?.city ?? '',
          destinationStationName: assignedRoute.destinationStation?.name ?? '',
        }
      : null,
    vehicles,
    compliance: {
      isLicenseValid,
      hasValidVehicle,
      canAnnounceTrip,
      aprStatus: canAnnounceTrip ? 'APR_READY' : 'BLOCKED',
      complianceErrors,
    },
  };
}

/** Demand on the driver's own route, in both directions; other routes are not shown. */
export async function getDriverDemand(driverId: string, query: DemandQueryInput) {
  const nowDate = new Date();
  const now = nowDate.getTime();
  const { date, start, end } = getDemandDayBounds(query.date, nowDate);

  const routes = await getDriverRoutes(driverId);
  let candidateRoutes = routes;
  if (query.routeId) {
    candidateRoutes = routes.filter((r) => r.id === query.routeId);
    if (candidateRoutes.length === 0) {
      const other = await db.orm.public.Route.where({ id: query.routeId, isActive: true }).first();
      throw other
        ? Errors.forbidden(
            'ROUTE_NOT_ALLOWED',
            'Drivers can only use the route they are registered on',
          )
        : Errors.notFound('ROUTE_NOT_FOUND', 'Selected route not found or inactive');
    }
  }

  const routeByPair = new Map(
    routes.map((r) => [`${r.originStationId}->${r.destinationStationId}`, r]),
  );

  const wantedRouteIds = routes.map((r) => r.id);

  const [trips, tripRequests] =
    wantedRouteIds.length === 0
      ? [[], []]
      : await Promise.all([
          db.orm.public.Trip.where((t) => t.status.in(DEMAND_TRIP_INCLUDED_STATUSES))
            .where((t) => t.routeId.in(wantedRouteIds))
            .where((t) => t.plannedDeparture.gte(start))
            .where((t) => t.plannedDeparture.lt(end))
            .include('reservations', (res) =>
              res.where((r) => r.status.in(DEMAND_RESERVATION_STATUSES)),
            )
            .all(),
          db.orm.public.TripRequest.where((req) => req.routeId.in(wantedRouteIds))
            .where((req) => req.requestedDate.gte(start))
            .where((req) => req.requestedDate.lt(end))
            .all(),
        ]);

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
    const estimatedDurationMinutes = Math.ceil(
      calculateTripDurationMs(
        outboundRoute.distanceKm,
        env.TRIP_AVERAGE_SPEED_KMH,
        env.TRIP_DEFAULT_DURATION_MINUTES,
      ) / 60_000,
    );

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
      estimatedDurationMinutes,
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
