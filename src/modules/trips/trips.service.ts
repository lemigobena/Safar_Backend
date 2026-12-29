import { formatDriverTripAlertSms } from '../../adapters/sms.js';
import { sendSmsOrRetry } from '../../adapters/smsRetry.js';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import type { Models } from '../../generated/prisma/contract.d.js';
import { publishToDriver, publishTripChanged } from '../../realtime/liveEvents.js';
import { isBeyondAdvanceWindow, MAX_ADVANCE_DAYS } from '../../utils/advanceWindow.js';
import { formatEthiopianDateTime, getEthiopianDayBounds } from '../../utils/ethiopianTime.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { type SeatRow, seatRowsOf, type VehicleType } from '../../utils/seatLayout.js';
import { calculateTripDurationMs } from '../../utils/tripDuration.js';
import { type DbExecutor, logAudit } from '../audit/audit.service.js';
import { assertDriverMayUseRoute } from '../drivers/assignedRoute.js';
import type {
  AnnounceRoundTripInput,
  AnnounceTripInput,
  DriverTripsQueryInput,
  ReportDelayCancelInput,
} from './trips.schema.js';

const OVERLAP_ACTIVE_STATUSES: readonly Models.public_Trip['status'][] = [
  'Announced',
  'Boarding',
  'Approved',
  'Delayed',
  'Departed',
];

const DELAYABLE_TRIP_STATUSES = new Set<Models.public_Trip['status']>([
  'Announced',
  'Boarding',
  'Approved',
  'Delayed',
]);

const NON_CANCELABLE_TRIP_STATUSES = new Set<Models.public_Trip['status']>([
  'Arrived',
  'Cancelled',
  'Departed',
]);

async function getTripDelayTotalsMap(
  tripIds: readonly string[],
  executor: DbExecutor = db,
): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (tripIds.length === 0) return totals;

  const audits = await executor.orm.public.AuditLog.where({
    entityType: 'Trip',
    action: 'TRIP_DELAY_REPORTED',
  })
    .where((a) => a.entityId.in(tripIds))
    .all();

  for (const audit of audits) {
    const val = audit.newValue as { delayMinutes?: unknown } | null;
    if (val && typeof val.delayMinutes === 'number' && Number.isFinite(val.delayMinutes)) {
      totals.set(audit.entityId, (totals.get(audit.entityId) ?? 0) + val.delayMinutes);
    }
  }

  return totals;
}

function computeEstimatedDeparture(
  plannedDeparture: Date,
  totalDelayMinutes: number,
  status?: Models.public_Trip['status'],
): string | null {
  if (totalDelayMinutes <= 0 || status === 'Cancelled') {
    return null;
  }
  return new Date(plannedDeparture.getTime() + totalDelayMinutes * 60_000).toISOString();
}

function assertDriverLicenseValidAt(
  licenseExpiry: Date,
  targetTime: Date,
  now: Date,
): void {
  if (licenseExpiry.getTime() <= now.getTime()) {
    throw Errors.forbidden(
      'LICENSE_EXPIRED',
      'Driving license has expired. Renew via Station Operator before announcing a trip.',
    );
  }
  if (licenseExpiry.getTime() <= targetTime.getTime()) {
    throw Errors.forbidden(
      'LICENSE_EXPIRES_BEFORE_DEPARTURE',
      'Driving license expires before the planned departure. Renew via Station Operator before announcing a trip.',
    );
  }
}

function assertVehiclePermitValidAt(
  permitExpiry: Date,
  targetTime: Date,
  now: Date,
): void {
  if (permitExpiry.getTime() <= now.getTime()) {
    throw Errors.forbidden(
      'PERMIT_EXPIRED',
      'Vehicle operating permit has expired. Renew via Station Operator before announcing a trip.',
    );
  }
  if (permitExpiry.getTime() <= targetTime.getTime()) {
    throw Errors.forbidden(
      'PERMIT_EXPIRES_BEFORE_DEPARTURE',
      'Vehicle operating permit expires before the planned departure. Renew via Station Operator before announcing a trip.',
    );
  }
}

export interface DriverTripSummaryView {
  id: string;
  routeId: string;
  origin: string;
  originStationName: string;
  destination: string;
  destinationStationName: string;
  stationId: string;
  stationName: string;
  vehicleId: string;
  plateNo: string;
  plannedDeparture: string;
  actualDeparture: string | null;
  totalDelayMinutes: number;
  estimatedDeparture: string | null;
  status: string;
  isFlagged: boolean;
  delayOrCancelNote: string | null;
  officialFareEtb: number;
  capacity: number;
  vehicleType: VehicleType | null;
  seatRows: SeatRow[] | null;
  bookedSeats: number;
  lockedSeats: number;
  availableSeats: number;
  approvalCode: string | null;
  approvalDecision: 'Approved' | 'Rejected' | null;
  approvalReason: string | null;
  channelSync: readonly ['Web', 'Mobile', 'USSD'];
}

const LIST_RESERVATION_STATUSES: readonly Models.public_Reservation['status'][] = [
  'Confirmed',
  'Locked',
];

export async function listDriverTrips(driverId: string, query: DriverTripsQueryInput) {
  const now = Date.now();
  const dayBounds = query.date ? getEthiopianDayBounds(query.date) : null;

  const baseQuery = db.orm.public.Trip.where({
    driverId,
    ...(query.status ? { status: query.status } : {}),
  });

  const filteredQuery = (() => {
    if (!dayBounds) return baseQuery;
    const { start, end } = dayBounds;
    return baseQuery
      .where((t) => t.plannedDeparture.gte(start))
      .where((t) => t.plannedDeparture.lt(end));
  })();

  const trips = await filteredQuery
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('reservations', (res) =>
      res.where((r) => r.status.in(LIST_RESERVATION_STATUSES)),
    )
    .include('approval')
    .orderBy((t) => t.plannedDeparture.desc())
    .orderBy((t) => t.id.asc())
    .all();

  const matchingTrips = trips.filter((trip) => {
    const route = trip.route;
    const vehicle = trip.vehicle;
    const station = trip.station;
    return Boolean(route && vehicle && station && route.originStation && route.destinationStation);
  });

  matchingTrips.sort((a, b) => {
    const depDiff = b.plannedDeparture.getTime() - a.plannedDeparture.getTime();
    if (depDiff !== 0) return depDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const offset = query.offset ?? 0;
  const pagedTrips =
    query.limit !== undefined
      ? matchingTrips.slice(offset, offset + query.limit)
      : offset > 0
        ? matchingTrips.slice(offset)
        : matchingTrips;

  const delayTotals = await getTripDelayTotalsMap(pagedTrips.map((t) => t.id));
  const items: DriverTripSummaryView[] = [];

  for (const trip of pagedTrips) {
    const route = trip.route;
    const vehicle = trip.vehicle;
    const station = trip.station;
    if (!route || !vehicle || !station || !route.originStation || !route.destinationStation) {
      continue;
    }

    let bookedSeats = 0;
    let lockedSeats = 0;
    for (const res of trip.reservations) {
      if (res.status === 'Confirmed') {
        bookedSeats += 1;
      } else if (
        res.status === 'Locked' &&
        res.lockedUntil !== null &&
        res.lockedUntil.getTime() > now
      ) {
        lockedSeats += 1;
      }
    }

    const totalDelayMinutes =
      trip.status === 'Cancelled' ? 0 : (delayTotals.get(trip.id) ?? 0);
    const estimatedDeparture = computeEstimatedDeparture(
      trip.plannedDeparture,
      totalDelayMinutes,
      trip.status,
    );

    const capacity = vehicle.seatCapacity;
    items.push({
      id: trip.id,
      routeId: trip.routeId,
      origin: route.originStation.city,
      originStationName: route.originStation.name,
      destination: route.destinationStation.city,
      destinationStationName: route.destinationStation.name,
      stationId: trip.stationId,
      stationName: station.name,
      vehicleId: trip.vehicleId,
      plateNo: vehicle.plateNo,
      plannedDeparture: trip.plannedDeparture.toISOString(),
      actualDeparture: trip.actualDeparture ? trip.actualDeparture.toISOString() : null,
      totalDelayMinutes,
      estimatedDeparture,
      status: trip.status,
      isFlagged: trip.isFlagged,
      delayOrCancelNote: trip.delayOrCancelNote,
      officialFareEtb: decimalToNumber(route.officialFare),
      capacity,
      vehicleType: vehicle.vehicleType,
      seatRows: seatRowsOf(vehicle),
      bookedSeats,
      lockedSeats,
      availableSeats: Math.max(0, capacity - bookedSeats - lockedSeats),
      approvalCode: trip.approval?.approvalCode ?? null,
      approvalDecision: trip.approval?.decision ?? null,
      approvalReason: trip.approval?.reason ?? null,
      channelSync: ['Web', 'Mobile', 'USSD'],
    });
  }

  return items;
}

export interface TripTimeInterval {
  startMs: number;
  endMs: number;
}

interface AnnouncedTripSpec {
  routeId: string;
  stationId: string;
  driverId: string;
  vehicleId: string;
  plateNo: string;
  plannedDeparture: Date;
  offeredSeats: number;
  officialFareEtb: number;
  channel: 'Mobile' | 'USSD';
  now: Date;
  leg?: 'going' | 'return';
}

export interface CreatedTripRow {
  id: string;
  routeId: string;
  stationId: string;
  vehicleId: string;
  plannedDeparture: Date;
  status: Models.public_Trip['status'];
  isFlagged: boolean;
}

interface StationSummary {
  city: string;
  name: string;
}

function assertWithinAdvanceWindow(departure: Date, from: Date): void {
  if (isBeyondAdvanceWindow(departure, from)) {
    throw Errors.badRequest(
      'INVALID_DEPARTURE_TIME',
      `Departure cannot be more than ${MAX_ADVANCE_DAYS} days ahead`,
      { maxAdvanceDays: MAX_ADVANCE_DAYS },
    );
  }
}

async function validateAnnounceTripBase(
  driverId: string,
  input: AnnounceTripInput,
  now: Date,
) {
  const depDate = new Date(input.plannedDeparture);

  if (Number.isNaN(depDate.getTime()) || depDate.getTime() <= now.getTime()) {
    throw Errors.badRequest(
      'INVALID_DEPARTURE_TIME',
      'Planned departure time must be in the future',
    );
  }
  assertWithinAdvanceWindow(depDate, now);

  const driver = await db.orm.public.Driver.where({ id: driverId }).first();
  if (!driver) {
    throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
  }
  if (!driver.isActive) {
    throw Errors.forbidden('DRIVER_INACTIVE', 'Driver account is inactive');
  }
  assertDriverLicenseValidAt(driver.licenseExpiry, depDate, now);

  const vehicle = await db.orm.public.Vehicle.where({ id: input.vehicleId }).first();

  if (!vehicle || vehicle.driverId !== driverId) {
    throw Errors.notFound('VEHICLE_NOT_FOUND', 'Registered vehicle not found for this driver');
  }
  assertVehiclePermitValidAt(vehicle.permitExpiry, depDate, now);

  const offeredSeats = input.offeredSeats ?? vehicle.seatCapacity;
  if (offeredSeats > vehicle.seatCapacity) {
    throw Errors.badRequest(
      'CAPACITY_EXCEEDED',
      `Offered seats (${offeredSeats}) cannot exceed vehicle capacity (${vehicle.seatCapacity})`,
      { offeredSeats, seatCapacity: vehicle.seatCapacity },
    );
  }

  const route = await db.orm.public.Route.where({ id: input.routeId })
    .include('originStation')
    .include('destinationStation')
    .first();

  if (!route || !route.isActive || !route.originStation || !route.destinationStation) {
    throw Errors.notFound('ROUTE_NOT_FOUND', 'Selected route not found or inactive');
  }

  await assertDriverMayUseRoute(driver.assignedRouteId, route);

  if (input.stationId && input.stationId !== route.originStationId) {
    throw Errors.badRequest(
      'STATION_ROUTE_MISMATCH',
      'Departure station must match the selected route origin station',
    );
  }

  return {
    depDate,
    driver,
    vehicle,
    offeredSeats,
    route,
    originStation: route.originStation,
    destinationStation: route.destinationStation,
    officialFareEtb: decimalToNumber(route.officialFare),
  };
}

async function assertNoTripOverlap(
  tx: DbExecutor,
  driverId: string,
  vehicleId: string,
  intervals: readonly TripTimeInterval[],
): Promise<void> {
  const candidateTrips = await tx.orm.public.Trip.where((t, { fns }) =>
    fns.or(t.driverId.eq(driverId), t.vehicleId.eq(vehicleId)),
  )
    .where((t) => t.status.in(OVERLAP_ACTIVE_STATUSES))
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .orderBy((t) => t.plannedDeparture.asc())
    .all();

  const delayTotals = await getTripDelayTotalsMap(
    candidateTrips.map((t) => t.id),
    tx,
  );

  const existingWindows = candidateTrips.map((existing) => {
    const delayMins = delayTotals.get(existing.id) ?? 0;
    const startMs = existing.plannedDeparture.getTime() + delayMins * 60_000;
    const durationMs = calculateTripDurationMs(
      existing.route?.distanceKm,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    return {
      existing,
      startMs,
      endMs: startMs + durationMs,
    };
  });

  for (const interval of intervals) {
    for (const { existing, startMs: existingStartMs, endMs: existingEndMs } of existingWindows) {
      if (interval.startMs < existingEndMs && existingStartMs < interval.endMs) {
        const originCity = existing.route?.originStation?.city ?? 'Origin';
        const destCity = existing.route?.destinationStation?.city ?? 'Destination';
        const startEat = formatEthiopianDateTime(new Date(existingStartMs));
        const endEat = formatEthiopianDateTime(new Date(existingEndMs));
        throw Errors.conflict(
          'TRIP_OVERLAP',
          `Trip overlaps with existing ${originCity} -> ${destCity} trip (${startEat} to ${endEat})`,
          {
            conflictingTripId: existing.id,
            route: `${originCity} -> ${destCity}`,
            startTimeEat: startEat,
            endTimeEat: endEat,
          },
        );
      }
    }
  }
}

async function createAndAuditAnnouncedTrips(
  tx: DbExecutor,
  specs: readonly AnnouncedTripSpec[],
): Promise<CreatedTripRow[]> {
  const createdEntries: Array<{ spec: AnnouncedTripSpec; trip: CreatedTripRow }> = [];

  for (const spec of specs) {
    const trip = await tx.orm.public.Trip.create({
      routeId: spec.routeId,
      stationId: spec.stationId,
      driverId: spec.driverId,
      vehicleId: spec.vehicleId,
      plannedDeparture: spec.plannedDeparture,
      status: 'Announced',
      isFlagged: false,
      updatedAt: spec.now,
    });
    createdEntries.push({ spec, trip });
  }

  for (const [index, entry] of createdEntries.entries()) {
    const pairedEntry =
      createdEntries.length === 2 ? createdEntries[index === 0 ? 1 : 0] : undefined;

    await logAudit(
      {
        entityType: 'Trip',
        entityId: entry.trip.id,
        action: 'TRIP_ANNOUNCED',
        newValue: {
          routeId: entry.spec.routeId,
          stationId: entry.spec.stationId,
          vehicleId: entry.spec.vehicleId,
          plateNo: entry.spec.plateNo,
          plannedDeparture: entry.spec.plannedDeparture.toISOString(),
          offeredSeats: entry.spec.offeredSeats,
          officialFareEtb: entry.spec.officialFareEtb,
          status: 'Announced',
          ...(pairedEntry !== undefined ? { pairedTripId: pairedEntry.trip.id } : {}),
          ...(entry.spec.leg !== undefined ? { leg: entry.spec.leg } : {}),
        },
        actorId: entry.spec.driverId,
        actorRole: 'DRIVER',
        channel: entry.spec.channel,
      },
      tx,
    );
  }

  return createdEntries.map((entry) => entry.trip);
}

function mapAnnouncedTripResponse(params: {
  trip: CreatedTripRow;
  originStation: StationSummary;
  destinationStation: StationSummary;
  vehicle: {
    plateNo: string;
    vehicleType: VehicleType | null;
    seatCapacity: number;
    seatLayout: string | null;
  };
  offeredSeats: number;
  officialFareEtb: number;
}) {
  const { trip, originStation, destinationStation, vehicle, offeredSeats, officialFareEtb } = params;
  return {
    id: trip.id,
    routeId: trip.routeId,
    origin: originStation.city,
    originStationName: originStation.name,
    destination: destinationStation.city,
    destinationStationName: destinationStation.name,
    stationId: trip.stationId,
    stationName: originStation.name,
    vehicleId: trip.vehicleId,
    plateNo: vehicle.plateNo,
    plannedDeparture: trip.plannedDeparture.toISOString(),
    actualDeparture: null,
    status: trip.status,
    isFlagged: trip.isFlagged,
    delayOrCancelNote: null,
    officialFareEtb,
    capacity: vehicle.seatCapacity,
    vehicleType: vehicle.vehicleType,
    seatRows: seatRowsOf(vehicle),
    offeredSeats,
    bookedSeats: 0,
    lockedSeats: 0,
    availableSeats: offeredSeats,
    approvalCode: null,
    approvalDecision: null,
    approvalReason: null,
    channelSync: ['Web', 'Mobile', 'USSD'] as const,
  };
}

export type SingleTripPlan = Awaited<ReturnType<typeof planSingleTrip>>;

/** Checks everything about one trip that does not depend on the driver's other trips. */
export async function planSingleTrip(driverId: string, input: AnnounceTripInput, now: Date) {
  const base = await validateAnnounceTripBase(driverId, input, now);
  const startMs = base.depDate.getTime();
  const durationMs = calculateTripDurationMs(
    base.route.distanceKm,
    env.TRIP_AVERAGE_SPEED_KMH,
    env.TRIP_DEFAULT_DURATION_MINUTES,
  );
  const interval: TripTimeInterval = { startMs, endMs: startMs + durationMs };
  return { ...base, driverId, channel: input.channel, now, interval };
}

/** Locks the driver row, so everything that books this driver's time runs one after another. */
export async function lockDriver(tx: DbExecutor, driverId: string, now: Date): Promise<void> {
  await tx.orm.public.Driver.where({ id: driverId }).update({ updatedAt: now });
}

export async function assertSingleTripFits(tx: DbExecutor, plan: SingleTripPlan): Promise<void> {
  await assertNoTripOverlap(tx, plan.driverId, plan.vehicle.id, [plan.interval]);
}

/** Creates the planned trip. The caller must hold the driver lock. */
export async function createSingleTrip(
  tx: DbExecutor,
  plan: SingleTripPlan,
): Promise<CreatedTripRow> {
  await assertSingleTripFits(tx, plan);

  const [trip] = await createAndAuditAnnouncedTrips(tx, [
    {
      routeId: plan.route.id,
      stationId: plan.route.originStationId,
      driverId: plan.driverId,
      vehicleId: plan.vehicle.id,
      plateNo: plan.vehicle.plateNo,
      plannedDeparture: plan.depDate,
      offeredSeats: plan.offeredSeats,
      officialFareEtb: plan.officialFareEtb,
      channel: plan.channel,
      now: plan.now,
    },
  ]);

  if (!trip) {
    throw new Error('Failed to create announced trip');
  }

  return trip;
}

export function toAnnouncedTripView(plan: SingleTripPlan, trip: CreatedTripRow) {
  return mapAnnouncedTripResponse({
    trip,
    originStation: plan.originStation,
    destinationStation: plan.destinationStation,
    vehicle: plan.vehicle,
    offeredSeats: plan.offeredSeats,
    officialFareEtb: plan.officialFareEtb,
  });
}

export async function announceDriverTrip(driverId: string, input: AnnounceTripInput) {
  const plan = await planSingleTrip(driverId, input, new Date());
  const created = await db.transaction(async (tx) => {
    await lockDriver(tx, driverId, plan.now);
    return createSingleTrip(tx, plan);
  });
  publishToDriver(driverId, { type: 'trip', tripId: created.id });
  return toAnnouncedTripView(plan, created);
}

export async function announceDriverRoundTrip(driverId: string, input: AnnounceRoundTripInput) {
  const now = new Date();
  const {
    depDate: goingDepDate,
    driver,
    vehicle,
    offeredSeats,
    route: goingRoute,
    originStation: goingOriginStation,
    destinationStation: goingDestinationStation,
    officialFareEtb: goingFareEtb,
  } = await validateAnnounceTripBase(driverId, input, now);

  const returnRoute = await db.orm.public.Route.where({
    originStationId: goingRoute.destinationStationId,
    destinationStationId: goingRoute.originStationId,
    isActive: true,
  })
    .include('originStation')
    .include('destinationStation')
    .first();

  if (!returnRoute || !returnRoute.originStation || !returnRoute.destinationStation) {
    throw Errors.notFound(
      'RETURN_ROUTE_NOT_FOUND',
      'Active return route not found for this corridor',
    );
  }

  const returnDepDate = new Date(input.returnDeparture);
  if (Number.isNaN(returnDepDate.getTime())) {
    throw Errors.badRequest(
      'INVALID_DEPARTURE_TIME',
      'Return departure time is invalid',
    );
  }

  const goingDurationMs = calculateTripDurationMs(
    goingRoute.distanceKm,
    env.TRIP_AVERAGE_SPEED_KMH,
    env.TRIP_DEFAULT_DURATION_MINUTES,
  );
  const earliestReturnDate = new Date(goingDepDate.getTime() + goingDurationMs);

  if (returnDepDate.getTime() < earliestReturnDate.getTime()) {
    const earliestReturn = earliestReturnDate.toISOString();
    const earliestReturnEat = formatEthiopianDateTime(earliestReturnDate);
    throw Errors.badRequest(
      'RETURN_TOO_EARLY',
      `Return departure cannot be earlier than estimated arrival (${earliestReturnEat})`,
      {
        earliestReturn,
        earliestReturnEat,
      },
    );
  }
  assertWithinAdvanceWindow(returnDepDate, goingDepDate);

  assertDriverLicenseValidAt(driver.licenseExpiry, returnDepDate, now);
  assertVehiclePermitValidAt(vehicle.permitExpiry, returnDepDate, now);

  const returnOriginStation = returnRoute.originStation;
  const returnDestinationStation = returnRoute.destinationStation;
  const returnFareEtb = decimalToNumber(returnRoute.officialFare);

  const goingInterval: TripTimeInterval = {
    startMs: goingDepDate.getTime(),
    endMs: goingDepDate.getTime() + goingDurationMs,
  };
  const returnDurationMs = calculateTripDurationMs(
    returnRoute.distanceKm,
    env.TRIP_AVERAGE_SPEED_KMH,
    env.TRIP_DEFAULT_DURATION_MINUTES,
  );
  const returnInterval: TripTimeInterval = {
    startMs: returnDepDate.getTime(),
    endMs: returnDepDate.getTime() + returnDurationMs,
  };

  const { goingTrip, returnTrip } = await db.transaction(async (tx) => {
    // Update the driver row first so concurrent announcements for this driver serialize on the row lock.
    await tx.orm.public.Driver.where({ id: driverId }).update({ updatedAt: now });

    await assertNoTripOverlap(tx, driverId, vehicle.id, [goingInterval, returnInterval]);

    const [createdGoing, createdReturn] = await createAndAuditAnnouncedTrips(tx, [
      {
        routeId: goingRoute.id,
        stationId: goingRoute.originStationId,
        driverId,
        vehicleId: vehicle.id,
        plateNo: vehicle.plateNo,
        plannedDeparture: goingDepDate,
        offeredSeats,
        officialFareEtb: goingFareEtb,
        channel: input.channel,
        now,
        leg: 'going',
      },
      {
        routeId: returnRoute.id,
        stationId: returnRoute.originStationId,
        driverId,
        vehicleId: vehicle.id,
        plateNo: vehicle.plateNo,
        plannedDeparture: returnDepDate,
        offeredSeats,
        officialFareEtb: returnFareEtb,
        channel: input.channel,
        now,
        leg: 'return',
      },
    ]);

    if (!createdGoing || !createdReturn) {
      throw new Error('Failed to create announced round trips');
    }

    return {
      goingTrip: createdGoing,
      returnTrip: createdReturn,
    };
  });
  publishToDriver(driverId, { type: 'trip', tripId: goingTrip.id });

  return {
    trip: mapAnnouncedTripResponse({
      trip: goingTrip,
      originStation: goingOriginStation,
      destinationStation: goingDestinationStation,
      vehicle,
      offeredSeats,
      officialFareEtb: goingFareEtb,
    }),
    returnTrip: mapAnnouncedTripResponse({
      trip: returnTrip,
      originStation: returnOriginStation,
      destinationStation: returnDestinationStation,
      vehicle,
      offeredSeats,
      officialFareEtb: returnFareEtb,
    }),
  };
}

export interface ManifestPassengerItem {
  reservationId: string;
  seatNo: number;
  passengerName: string;
  bookingCode: string;
  channel: 'Web' | 'Mobile' | 'USSD' | 'WalkIn';
  status: 'Confirmed' | 'Locked';
  /** How a completed payment was made; null while nothing is paid. */
  paidWith: 'Digital' | 'Cash' | null;
  lockedUntil: string | null;
}

export async function getDriverTripManifest(driverId: string, tripId: string) {
  const now = Date.now();

  const trip = await db.orm.public.Trip.where({ id: tripId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('approval')
    .include('reservations', (res) => res.include('passenger').include('payment'))
    .first();

  if (!trip) {
    throw Errors.notFound('TRIP_NOT_FOUND', 'Trip not found');
  }

  if (trip.driverId !== driverId) {
    throw Errors.forbidden(
      'TRIP_FORBIDDEN',
      'Drivers can only view manifests for their own trips',
    );
  }

  const route = trip.route;
  const vehicle = trip.vehicle;
  const station = trip.station;
  if (!route || !vehicle || !station || !route.originStation || !route.destinationStation) {
    throw Errors.notFound('TRIP_RELATIONS_MISSING', 'Trip route or vehicle profile missing');
  }

  const delayTotals = await getTripDelayTotalsMap([trip.id]);
  const totalDelayMinutes =
    trip.status === 'Cancelled' ? 0 : (delayTotals.get(trip.id) ?? 0);
  const estimatedDeparture = computeEstimatedDeparture(
    trip.plannedDeparture,
    totalDelayMinutes,
    trip.status,
  );

  const manifest: ManifestPassengerItem[] = [];
  for (const res of trip.reservations) {
    const isConfirmed = res.status === 'Confirmed';
    const isValidLock =
      res.status === 'Locked' &&
      res.lockedUntil !== null &&
      res.lockedUntil.getTime() > now;

    if (!isConfirmed && !isValidLock) continue;

    // Deliberately omit passenger phone & payment credentials per SRS 3.5 #4.
    manifest.push({
      reservationId: res.id,
      seatNo: res.seatNo,
      passengerName: res.passenger?.name ?? res.walkInName ?? 'Passenger',
      bookingCode: res.bookingCode,
      channel: res.channel,
      status: isConfirmed ? 'Confirmed' : 'Locked',
      paidWith:
        res.payment?.status !== 'Paid'
          ? null
          : res.payment.method === 'OperatorCash'
            ? 'Cash'
            : 'Digital',
      lockedUntil: isValidLock && res.lockedUntil ? res.lockedUntil.toISOString() : null,
    });
  }

  manifest.sort((a, b) => a.seatNo - b.seatNo);

  const confirmedCount = manifest.filter((m) => m.status === 'Confirmed').length;
  const lockedCount = manifest.filter((m) => m.status === 'Locked').length;

  return {
    trip: {
      id: trip.id,
      origin: route.originStation.city,
      originStationName: route.originStation.name,
      destination: route.destinationStation.city,
      destinationStationName: route.destinationStation.name,
      stationName: station.name,
      plateNo: vehicle.plateNo,
      plannedDeparture: trip.plannedDeparture.toISOString(),
      totalDelayMinutes,
      estimatedDeparture,
      status: trip.status,
      isFlagged: trip.isFlagged,
      delayOrCancelNote: trip.delayOrCancelNote,
      officialFareEtb: decimalToNumber(route.officialFare),
      capacity: vehicle.seatCapacity,
      vehicleType: vehicle.vehicleType,
      seatRows: seatRowsOf(vehicle),
      confirmedSeats: confirmedCount,
      lockedSeats: lockedCount,
      availableSeats: Math.max(0, vehicle.seatCapacity - confirmedCount - lockedCount),
      approvalCode: trip.approval?.approvalCode ?? null,
      approvalDecision: trip.approval?.decision ?? null,
      approvalReason: trip.approval?.reason ?? null,
    },
    manifest,
  };
}

export async function reportDriverTripDelayOrCancel(
  driverId: string,
  tripId: string,
  input: ReportDelayCancelInput,
) {
  const now = new Date();

  const trip = await db.orm.public.Trip.where({ id: tripId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .first();

  if (!trip) {
    throw Errors.notFound('TRIP_NOT_FOUND', 'Trip not found');
  }

  if (trip.driverId !== driverId) {
    throw Errors.forbidden(
      'TRIP_FORBIDDEN',
      'Drivers can only report delays or cancellations on their own trips',
    );
  }

  if (input.status === 'Delayed') {
    if (!DELAYABLE_TRIP_STATUSES.has(trip.status)) {
      throw Errors.conflict(
        'INVALID_TRIP_STATE',
        `Cannot mark trip as Delayed when current status is ${trip.status}`,
        { currentStatus: trip.status },
      );
    }
  } else if (NON_CANCELABLE_TRIP_STATUSES.has(trip.status)) {
    throw Errors.conflict(
      'INVALID_TRIP_STATE',
      `Cannot mark trip as Cancelled when current status is ${trip.status}`,
      { currentStatus: trip.status },
    );
  }

  const {
    resultStatus,
    note,
    totalDelayMinutes,
    estimatedDeparture,
    refundsInitiated,
    reservationsCancelled,
    reservationsToNotify,
  } = await db.transaction(async (tx) => {
    // Update updatedAt first to lock the Trip row and observe the latest committed state.
    const lockedTrip = await tx.orm.public.Trip.where({ id: trip.id }).update({
      updatedAt: now,
    });

    if (!lockedTrip) {
      throw Errors.notFound('TRIP_NOT_FOUND', 'Trip not found');
    }

    if (input.status === 'Delayed') {
      if (!DELAYABLE_TRIP_STATUSES.has(lockedTrip.status)) {
        throw Errors.conflict(
          'INVALID_TRIP_STATE',
          `Cannot mark trip as Delayed because current status is ${lockedTrip.status}`,
          { currentStatus: lockedTrip.status },
        );
      }

      const delayTotals = await getTripDelayTotalsMap([lockedTrip.id], tx);
      const previousDelayMinutes = delayTotals.get(lockedTrip.id) ?? 0;
      const addedDelayMinutes = input.delayMinutes ?? 0;
      const txTotalDelayMinutes = previousDelayMinutes + addedDelayMinutes;
      const newDeparture = new Date(
        lockedTrip.plannedDeparture.getTime() + txTotalDelayMinutes * 60_000,
      );

      const driver = await tx.orm.public.Driver.where({ id: driverId }).first();
      if (!driver) {
        throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
      }
      assertDriverLicenseValidAt(driver.licenseExpiry, newDeparture, now);

      const vehicle = await tx.orm.public.Vehicle.where({ id: lockedTrip.vehicleId }).first();
      if (!vehicle) {
        throw Errors.notFound('VEHICLE_NOT_FOUND', 'Registered vehicle not found');
      }
      assertVehiclePermitValidAt(vehicle.permitExpiry, newDeparture, now);

      const nextStatus: Models.public_Trip['status'] =
        lockedTrip.status === 'Approved' ? 'Approved' : 'Delayed';
      const txNote = `Delayed +${txTotalDelayMinutes}m: ${input.reason}`;
      const txEstimatedDeparture = newDeparture.toISOString();

      await tx.orm.public.Trip.where({ id: lockedTrip.id }).update({
        status: nextStatus,
        delayOrCancelNote: txNote,
        updatedAt: now,
      });

      const reservations = await tx.orm.public.Reservation.where({ tripId: lockedTrip.id })
        .include('passenger')
        .all();
      const confirmedReservations = reservations.filter((res) => res.status === 'Confirmed');

      await logAudit(
        {
          entityType: 'Trip',
          entityId: lockedTrip.id,
          action: 'TRIP_DELAY_REPORTED',
          oldValue: {
            status: lockedTrip.status,
            delayOrCancelNote: lockedTrip.delayOrCancelNote,
          },
          newValue: {
            status: nextStatus,
            delayOrCancelNote: txNote,
            delayMinutes: addedDelayMinutes,
            totalDelayMinutes: txTotalDelayMinutes,
            refundsInitiated: 0,
            reservationsCancelled: 0,
          },
          actorId: driverId,
          actorRole: 'DRIVER',
          channel: input.channel,
        },
        tx,
      );

      return {
        resultStatus: nextStatus,
        note: txNote,
        totalDelayMinutes: txTotalDelayMinutes,
        estimatedDeparture: txEstimatedDeparture,
        refundsInitiated: 0,
        reservationsCancelled: 0,
        reservationsToNotify: confirmedReservations,
      };
    }

    if (NON_CANCELABLE_TRIP_STATUSES.has(lockedTrip.status)) {
      throw Errors.conflict(
        'INVALID_TRIP_STATE',
        `Cannot mark trip as Cancelled because current status is ${lockedTrip.status}`,
        { currentStatus: lockedTrip.status },
      );
    }

    const txNote = `Cancelled: ${input.reason}`;
    await tx.orm.public.Trip.where({ id: lockedTrip.id }).update({
      status: 'Cancelled',
      delayOrCancelNote: txNote,
      updatedAt: now,
    });

    const reservations = await tx.orm.public.Reservation.where({ tripId: lockedTrip.id })
      .include('passenger')
      .include('payment')
      .all();

    const confirmedBeforeUpdate = reservations.filter((res) => res.status === 'Confirmed');

    let txRefundsInitiated = 0;
    let txReservationsCancelled = 0;

    for (const res of reservations) {
      if (res.status !== 'Confirmed' && res.status !== 'Locked') {
        continue;
      }

      await tx.orm.public.Reservation.where({ id: res.id }).update({
        status: 'Cancelled',
        lockedUntil: null,
        updatedAt: now,
      });
      txReservationsCancelled += 1;

      await logAudit(
        {
          entityType: 'Reservation',
          entityId: res.id,
          action: 'RESERVATION_CANCELLED',
          oldValue: { status: res.status },
          newValue: { status: 'Cancelled', reason: input.reason },
          actorId: driverId,
          actorRole: 'DRIVER',
          channel: input.channel,
        },
        tx,
      );

      if (res.payment && res.payment.status === 'Paid') {
        await tx.orm.public.Payment.where({ id: res.payment.id }).update({
          status: 'RefundPending',
          updatedAt: now,
        });
        txRefundsInitiated += 1;

        await logAudit(
          {
            entityType: 'Payment',
            entityId: res.payment.id,
            action: 'PAYMENT_REFUND_INITIATED',
            oldValue: { status: 'Paid' },
            newValue: { status: 'RefundPending', reason: input.reason },
            actorId: driverId,
            actorRole: 'DRIVER',
            channel: input.channel,
          },
          tx,
        );
      }
    }

    await logAudit(
      {
        entityType: 'Trip',
        entityId: lockedTrip.id,
        action: 'TRIP_CANCELLED',
        oldValue: {
          status: lockedTrip.status,
          delayOrCancelNote: lockedTrip.delayOrCancelNote,
        },
        newValue: {
          status: 'Cancelled',
          delayOrCancelNote: txNote,
          delayMinutes: null,
          refundsInitiated: txRefundsInitiated,
          reservationsCancelled: txReservationsCancelled,
        },
        actorId: driverId,
        actorRole: 'DRIVER',
        channel: input.channel,
      },
      tx,
    );

    return {
      resultStatus: 'Cancelled' as const,
      note: txNote,
      totalDelayMinutes: 0,
      estimatedDeparture: null,
      refundsInitiated: txRefundsInitiated,
      reservationsCancelled: txReservationsCancelled,
      reservationsToNotify: confirmedBeforeUpdate,
    };
  });

  publishTripChanged(trip.id);

  const origin = trip.route?.originStation?.city ?? 'Origin';
  const destination = trip.route?.destinationStation?.city ?? 'Destination';

  let notificationsSent = 0;
  for (const res of reservationsToNotify) {
    const recipientPhone = res.passenger?.phone ?? res.walkInPhone;
    if (!recipientPhone) continue;

    const lang = res.passenger?.preferredLang ?? 'EN';
    const message = formatDriverTripAlertSms({
      lang,
      event: input.status === 'Delayed' ? 'DELAYED' : 'CANCELLED',
      origin,
      destination,
      plannedDeparture: trip.plannedDeparture,
      ...(input.delayMinutes !== undefined ? { delayMinutes: input.delayMinutes } : {}),
      ...(input.status === 'Delayed' ? { totalDelayMinutes, estimatedDeparture } : {}),
      reason: input.reason,
      bookingCode: res.bookingCode,
    });

    const sent = await sendSmsOrRetry(
      {
        to: recipientPhone,
        message,
        lang,
        metadata: {
          tripId: trip.id,
          reservationId: res.id,
          event: input.status,
        },
      },
      `reservation:${res.id}`,
    );
    if (sent) notificationsSent += 1;
  }

  return {
    tripId: trip.id,
    status: resultStatus,
    delayOrCancelNote: note,
    totalDelayMinutes,
    estimatedDeparture,
    notificationsSent,
    refundsInitiated,
    reservationsCancelled,
  };
}


export type SeatAvailabilityStatus = 'available' | 'locked' | 'booked';

export interface SeatMapItem {
  seatNo: number;
  status: SeatAvailabilityStatus;
  lockedUntil: string | null;
  isMine: boolean;
}

export async function getTripSeatMap(
  tripId: string,
  viewerPassengerId?: string,
) {
  const now = new Date();

  const trip = await db.orm.public.Trip.where({ id: tripId })
    .include('route', (r) =>
      r.include('originStation').include('destinationStation'),
    )
    .include('vehicle')
    .include('reservations')
    .first();

  if (!trip || !trip.route || !trip.vehicle) {
    throw Errors.notFound('TRIP_NOT_FOUND', 'Trip not found');
  }

  const originStation = trip.route.originStation;
  const destinationStation = trip.route.destinationStation;
  const capacity = trip.vehicle.seatCapacity;

  const seatState = new Map<
    number,
    { status: SeatAvailabilityStatus; lockedUntil: string | null; isMine: boolean }
  >();

  for (const res of trip.reservations) {
    const isMine =
      viewerPassengerId !== undefined && res.passengerId === viewerPassengerId;

    if (res.status === 'Confirmed') {
      seatState.set(res.seatNo, {
        status: 'booked',
        lockedUntil: null,
        isMine,
      });
      continue;
    }

    if (
      res.status === 'Locked' &&
      res.lockedUntil !== null &&
      res.lockedUntil.getTime() > now.getTime()
    ) {
      const current = seatState.get(res.seatNo);
      if (current?.status === 'booked') continue;

      seatState.set(res.seatNo, {
        status: 'locked',
        lockedUntil: res.lockedUntil.toISOString(),
        isMine,
      });
    }
  }

  let availableSeats = 0;
  let lockedSeats = 0;
  let bookedSeats = 0;
  const seats: SeatMapItem[] = [];

  for (let seatNo = 1; seatNo <= capacity; seatNo += 1) {
    const state = seatState.get(seatNo);
    const status: SeatAvailabilityStatus = state?.status ?? 'available';

    if (status === 'available') availableSeats += 1;
    else if (status === 'locked') lockedSeats += 1;
    else bookedSeats += 1;

    seats.push({
      seatNo,
      status,
      lockedUntil: state?.lockedUntil ?? null,
      isMine: state?.isMine ?? false,
    });
  }

  return {
    trip: {
      id: trip.id,
      routeId: trip.routeId,
      origin: originStation?.city ?? '',
      destination: destinationStation?.city ?? '',
      plannedDeparture: trip.plannedDeparture.toISOString(),
      plateNo: trip.vehicle.plateNo,
      fareEtb: decimalToNumber(trip.route.officialFare),
      status: trip.status,
    },
    seatCapacity: capacity,
    availableSeats,
    lockedSeats,
    bookedSeats,
    layout: {
      type: '2+2' as const,
      columnsPerRow: 4,
      aisleAfterColumn: 2,
      vehicleType: trip.vehicle.vehicleType,
      // The real rows of this vehicle; draw these instead of 2+2 when present.
      rows: seatRowsOf(trip.vehicle),
    },
    seats,
  };
}
