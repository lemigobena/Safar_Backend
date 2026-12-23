import { formatDriverTripAlertSms, sendSms } from '../../adapters/ussdSms.adapter.js';
import { db } from '../../config/db.js';
import { getEthiopianDayBounds } from '../../utils/ethiopianTime.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type {
  AnnounceTripInput,
  DriverTripsQueryInput,
  ReportDelayCancelInput,
} from './trips.schema.js';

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
    const bounds = getEthiopianDayBounds(query.date);
    dayStart = bounds.start.getTime();
    dayEnd = bounds.end.getTime();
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
    if (dayStart !== null && dayEnd !== null && (depTs < dayStart || depTs >= dayEnd)) {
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

export interface ManifestPassengerItem {
  reservationId: string;
  seatNo: number;
  passengerName: string;
  bookingCode: string;
  channel: 'Web' | 'Mobile' | 'USSD' | 'WalkIn';
  status: 'Confirmed' | 'Locked';
  lockedUntil: string | null;
}

export async function getDriverTripManifest(driverId: string, tripId: string) {
  const now = Date.now();

  const trip = await db.orm.public.Trip.where({ id: tripId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('approval')
    .include('reservations', (res) => res.include('passenger'))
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
      status: trip.status,
      isFlagged: trip.isFlagged,
      delayOrCancelNote: trip.delayOrCancelNote,
      officialFareEtb: decimalToNumber(route.officialFare),
      capacity: vehicle.seatCapacity,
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

const NON_MUTABLE_TRIP_STATUSES = new Set(['Arrived', 'Cancelled', 'Departed']);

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

  if (NON_MUTABLE_TRIP_STATUSES.has(trip.status)) {
    throw Errors.conflict(
      'INVALID_TRIP_STATE',
      `Cannot mark trip as ${input.status} when current status is ${trip.status}`,
      { currentStatus: trip.status },
    );
  }

  const note =
    input.status === 'Delayed'
      ? `Delayed +${input.delayMinutes}m: ${input.reason}`
      : `Cancelled: ${input.reason}`;

  const estimatedDeparture =
    input.status === 'Delayed' && input.delayMinutes !== undefined
      ? new Date(trip.plannedDeparture.getTime() + input.delayMinutes * 60_000).toISOString()
      : null;

  const { refundsInitiated, reservationsCancelled, reservationsToNotify } =
    await db.transaction(async (tx) => {
      const updatedTrip = await tx.orm.public.Trip.where({
        id: trip.id,
        status: trip.status,
      }).update({
        status: input.status,
        delayOrCancelNote: note,
        updatedAt: now,
      });

      if (!updatedTrip) {
        throw Errors.conflict(
          'INVALID_TRIP_STATE',
          `Cannot mark trip as ${input.status} because trip status changed concurrently`,
        );
      }

      const reservations = await tx.orm.public.Reservation.where({ tripId: trip.id })
        .include('passenger')
        .include('payment')
        .all();

      const confirmedBeforeUpdate = reservations.filter((res) => res.status === 'Confirmed');

      let txRefundsInitiated = 0;
      let txReservationsCancelled = 0;

      if (input.status === 'Cancelled') {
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
      }

      await logAudit(
        {
          entityType: 'Trip',
          entityId: trip.id,
          action: input.status === 'Delayed' ? 'TRIP_DELAY_REPORTED' : 'TRIP_CANCELLED',
          oldValue: {
            status: trip.status,
            delayOrCancelNote: trip.delayOrCancelNote,
          },
          newValue: {
            status: input.status,
            delayOrCancelNote: note,
            delayMinutes: input.delayMinutes ?? null,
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
        refundsInitiated: txRefundsInitiated,
        reservationsCancelled: txReservationsCancelled,
        reservationsToNotify: confirmedBeforeUpdate,
      };
    });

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
      reason: input.reason,
      bookingCode: res.bookingCode,
    });

    try {
      await sendSms({
        to: recipientPhone,
        message,
        lang,
        metadata: {
          tripId: trip.id,
          reservationId: res.id,
          event: input.status,
        },
      });
      notificationsSent += 1;
    } catch (err) {
      const safeError =
        err instanceof Error
          ? err.message.replace(/\+?\d[\d\s()-]{6,}\d/g, '[redacted]')
          : 'Unknown SMS error';
      console.error('[TripsService] Failed to send trip alert SMS', {
        tripId: trip.id,
        reservationId: res.id,
        event: input.status,
        error: safeError,
      });
    }
  }

  return {
    tripId: trip.id,
    status: input.status,
    delayOrCancelNote: note,
    estimatedDeparture,
    notificationsSent,
    refundsInitiated,
    reservationsCancelled,
  };
}
