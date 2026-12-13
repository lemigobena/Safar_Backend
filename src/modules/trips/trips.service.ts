import { db } from '../../config/db.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { AnnounceTripInput, DriverTripsQueryInput } from './trips.schema.js';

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
  status: string;
  isFlagged: boolean;
  delayOrCancelNote: string | null;
  officialFareEtb: number;
  capacity: number;
  bookedSeats: number;
  lockedSeats: number;
  availableSeats: number;
  approvalCode: string | null;
  approvalDecision: 'Approved' | 'Rejected' | null;
  approvalReason: string | null;
  channelSync: readonly ['Web', 'Mobile', 'USSD'];
}

export async function listDriverTrips(driverId: string, query: DriverTripsQueryInput) {
  const now = Date.now();
  let dayStart: number | null = null;
  let dayEnd: number | null = null;
  if (query.date) {
    dayStart = new Date(`${query.date}T00:00:00.000Z`).getTime();
    dayEnd = new Date(`${query.date}T23:59:59.999Z`).getTime();
  }

  const trips = await db.orm.public.Trip.where({ driverId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('reservations')
    .include('approval')
    .orderBy((t) => t.plannedDeparture.desc())
    .all();

  const items: DriverTripSummaryView[] = [];

  for (const trip of trips) {
    if (query.status && trip.status !== query.status) continue;
    const depTs = trip.plannedDeparture.getTime();
    if (dayStart !== null && dayEnd !== null && (depTs < dayStart || depTs > dayEnd)) {
      continue;
    }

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
      status: trip.status,
      isFlagged: trip.isFlagged,
      delayOrCancelNote: trip.delayOrCancelNote,
      officialFareEtb: decimalToNumber(route.officialFare),
      capacity,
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

export async function announceDriverTrip(driverId: string, input: AnnounceTripInput) {
  const now = new Date();
  const depDate = new Date(input.plannedDeparture);

  if (Number.isNaN(depDate.getTime()) || depDate.getTime() <= now.getTime()) {
    throw Errors.badRequest(
      'INVALID_DEPARTURE_TIME',
      'Planned departure time must be in the future',
    );
  }

  const driver = await db.orm.public.Driver.where({ id: driverId }).first();
  if (!driver) {
    throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
  }
  if (!driver.isActive) {
    throw Errors.forbidden('DRIVER_INACTIVE', 'Driver account is inactive');
  }
  if (driver.licenseExpiry.getTime() <= now.getTime()) {
    throw Errors.forbidden(
      'LICENSE_EXPIRED',
      'Driving license has expired. Renew via Station Operator before announcing a trip.',
    );
  }

  const vehicle = await db.orm.public.Vehicle.where({ id: input.vehicleId })
    .include('trips', (t) => t.include('approval'))
    .first();

  if (!vehicle || vehicle.driverId !== driverId) {
    throw Errors.notFound('VEHICLE_NOT_FOUND', 'Registered vehicle not found for this driver');
  }

  if (vehicle.permitExpiry.getTime() <= now.getTime()) {
    throw Errors.forbidden(
      'PERMIT_EXPIRED',
      'Vehicle operating permit has expired. Renew via Station Operator before announcing a trip.',
    );
  }

  const latestApproval = vehicle.trips
    .map((t) => t.approval)
    .filter((a): a is NonNullable<typeof a> => a !== null)
    .sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime())[0];

  if (latestApproval && (!latestApproval.capabilityPassed || latestApproval.decision === 'Rejected')) {
    throw Errors.forbidden(
      'APR_COMPLIANCE_BLOCKED',
      'Latest APR capability check failed. Request Station Operator re-inspection first.',
    );
  }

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

  if (input.stationId && input.stationId !== route.originStationId) {
    throw Errors.badRequest(
      'STATION_ROUTE_MISMATCH',
      'Departure station must match the selected route origin station',
    );
  }

  const officialFareEtb = decimalToNumber(route.officialFare);

  const created = await db.transaction(async (tx) => {
    const trip = await tx.orm.public.Trip.create({
      routeId: route.id,
      stationId: route.originStationId,
      driverId,
      vehicleId: vehicle.id,
      plannedDeparture: depDate,
      status: 'Announced',
      isFlagged: false,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Trip',
        entityId: trip.id,
        action: 'TRIP_ANNOUNCED',
        newValue: {
          routeId: route.id,
          stationId: route.originStationId,
          vehicleId: vehicle.id,
          plateNo: vehicle.plateNo,
          plannedDeparture: depDate.toISOString(),
          offeredSeats,
          officialFareEtb,
          status: 'Announced',
        },
        actorId: driverId,
        actorRole: 'DRIVER',
        channel: input.channel,
      },
      tx,
    );

    return trip;
  });

  return {
    id: created.id,
    routeId: created.routeId,
    origin: route.originStation.city,
    originStationName: route.originStation.name,
    destination: route.destinationStation.city,
    destinationStationName: route.destinationStation.name,
    stationId: created.stationId,
    stationName: route.originStation.name,
    vehicleId: created.vehicleId,
    plateNo: vehicle.plateNo,
    plannedDeparture: created.plannedDeparture.toISOString(),
    actualDeparture: null,
    status: created.status,
    isFlagged: created.isFlagged,
    delayOrCancelNote: null,
    officialFareEtb,
    capacity: vehicle.seatCapacity,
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
