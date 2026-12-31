import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { expireStaleSeatLocks } from '../../jobs/seatLock.job.js';
import { publishTripChanged } from '../../realtime/liveEvents.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import type { StationActor } from '../approvals/approvals.service.js';
import { logAudit } from '../audit/audit.service.js';
import { assertOwnTrip, lockOwnTrip } from '../station-operators/stationTrip.js';
import { generateUniqueBookingCode } from './reservations.service.js';
import type { CheckoutReservationsInput, HoldSeatsInput } from './reservations.station.schema.js';

const COLUMNS = ['A', 'B', 'C', 'D'];
const CLOSED_STATUSES = ['Rejected', 'Departed', 'Arrived', 'Cancelled'];

/** The station's seat map has four seats per row: "03B" is seat 10. */
function seatNumber(label: string): number {
  return (Number(label.slice(0, 2)) - 1) * COLUMNS.length + COLUMNS.indexOf(label.slice(2)) + 1;
}

function seatLabel(seatNo: number): string {
  const row = Math.ceil(seatNo / COLUMNS.length);
  return `${String(row).padStart(2, '0')}${COLUMNS[(seatNo - 1) % COLUMNS.length]}`;
}

export interface StationReservationView {
  id: string;
  tripId: string;
  seatNo: number;
  seatLabel: string;
  walkInName: string;
  walkInPhone: string;
  bookingCode: string;
  channel: string;
  status: string;
  lockedUntil: string | null;
  createdAt: string;
}

interface ReservationRecord {
  id: string;
  tripId: string;
  seatNo: number;
  walkInName: string | null;
  walkInPhone: string | null;
  bookingCode: string;
  channel: string;
  status: string;
  lockedUntil: Date | null;
  createdAt: Date;
}

function toReservationView(row: ReservationRecord, passengerName = ''): StationReservationView {
  return {
    id: row.id,
    tripId: row.tripId,
    seatNo: row.seatNo,
    seatLabel: seatLabel(row.seatNo),
    walkInName: row.walkInName ?? passengerName,
    walkInPhone: row.walkInPhone ?? '',
    bookingCode: row.bookingCode,
    channel: row.channel,
    status: row.status,
    lockedUntil: row.status === 'Locked' ? (row.lockedUntil?.toISOString() ?? null) : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Every seat of the trip, whichever app it was booked in. */
export async function listReservationsForTrip(
  tripId: string,
  stationId: string | undefined,
): Promise<StationReservationView[]> {
  await expireStaleSeatLocks();
  const trip = await db.orm.public.Trip.where({ id: tripId }).first();
  if (!trip) throw Errors.notFound('TRIP_NOT_FOUND', `Trip ${tripId} not found`);
  assertOwnTrip(stationId, trip);
  const rows = await db.orm.public.Reservation.where({ tripId })
    .include('passenger')
    .orderBy((r) => r.createdAt.asc())
    .all();
  return rows.map((row) => toReservationView(row, row.passenger?.name));
}

export async function holdSeats(input: HoldSeatsInput, operator: StationActor) {
  await expireStaleSeatLocks();
  const seats = [...new Set(input.seats)].map((label) => ({ label, seatNo: seatNumber(label) }));

  const held = await db.transaction(async (tx) => {
    const now = new Date();
    const lockedUntil = new Date(now.getTime() + env.SEAT_LOCK_TTL_MINUTES * 60_000);
    const trip = await lockOwnTrip(tx, input.tripId, operator.stationId);
    if (CLOSED_STATUSES.includes(trip.status)) {
      throw Errors.conflict('TRIP_NOT_BOOKABLE', `Trip ${trip.id} is ${trip.status} and cannot accept bookings`);
    }

    const { seatCapacity } = trip.vehicle;
    const missing = seats.filter((s) => s.seatNo < 1 || s.seatNo > seatCapacity).map((s) => s.label);
    if (missing.length > 0) {
      throw Errors.badRequest('INVALID_SEAT_NUMBER', `This vehicle has no seat ${missing.join(', ')}`, { seatCapacity });
    }

    const taken = new Set(
      trip.reservations
        .filter((r) => r.status === 'Confirmed' || (r.status === 'Locked' && r.lockedUntil! > now))
        .map((r) => r.seatNo),
    );
    const conflictingSeats = seats.filter((s) => taken.has(s.seatNo)).map((s) => s.label);
    if (conflictingSeats.length > 0) {
      throw Errors.conflict('SEAT_CONFLICT', `Seat(s) already locked or occupied: ${conflictingSeats.join(', ')}`, {
        conflictingSeats,
      });
    }

    const reservations: StationReservationView[] = [];
    for (const { label, seatNo } of seats) {
      const created = await tx.orm.public.Reservation.create({
        tripId: trip.id,
        walkInName: input.walkInName,
        walkInPhone: input.walkInPhone,
        seatNo,
        bookingCode: await generateUniqueBookingCode(tx),
        channel: 'WalkIn',
        status: 'Locked',
        lockedUntil,
        updatedAt: now,
      });
      await logAudit(
        {
          entityType: 'Reservation',
          entityId: created.id,
          action: 'SEAT_LOCKED',
          newValue: {
            stationId: trip.stationId,
            tripId: trip.id,
            seatLabel: label,
            bookingCode: created.bookingCode,
            lockedUntil: lockedUntil.toISOString(),
          },
          actorId: operator.id,
          actorRole: 'STATION_OPERATOR',
          channel: 'StationOperatorWeb',
        },
        tx,
      );
      reservations.push(toReservationView(created));
    }
    return { lockedUntil: lockedUntil.toISOString(), reservations };
  });
  publishTripChanged(input.tripId);
  return held;
}

/** Records the payment of held walk-in seats. Seats that are already paid are not charged again. */
export async function checkoutReservations(input: CheckoutReservationsInput, operator: StationActor) {
  await expireStaleSeatLocks();
  const ids = [...new Set(input.reservationIds)];
  const first = await db.orm.public.Reservation.where({ id: ids[0]! }).first();
  if (!first) throw Errors.notFound('RESERVATION_NOT_FOUND', `Reservation ${ids[0]} not found`);

  const receipt = await db.transaction(async (tx) => {
    const now = new Date();
    const trip = await lockOwnTrip(tx, first.tripId, operator.stationId);
    const targets = ids.map((id) => {
      const row = trip.reservations.find((r) => r.id === id && r.channel === 'WalkIn');
      if (!row) throw Errors.notFound('RESERVATION_NOT_FOUND', `Walk-in reservation ${id} not found on this trip`);
      return row;
    });

    const expired = targets.filter(
      (r) => r.status !== 'Confirmed' && (r.status !== 'Locked' || r.lockedUntil! <= now),
    );
    if (expired.length > 0) {
      const expiredSeats = expired.map((r) => seatLabel(r.seatNo));
      throw Errors.conflict('LOCK_EXPIRED', `Seat lock expired for: ${expiredSeats.join(', ')}`, { expiredSeats });
    }
    if (targets.some((r) => r.status === 'Locked') && CLOSED_STATUSES.includes(trip.status)) {
      throw Errors.conflict('TRIP_NOT_BOOKABLE', `Trip ${trip.id} is ${trip.status} and cannot accept bookings`);
    }

    const reservations: StationReservationView[] = [];
    const payments = [];
    for (const row of targets) {
      let payment = row.payment;
      if (row.status === 'Locked') {
        await tx.orm.public.Reservation.where({ id: row.id }).update({
          status: 'Confirmed',
          lockedUntil: null,
          updatedAt: now,
        });
        payment = await tx.orm.public.Payment.create({
          reservationId: row.id,
          amount: trip.route!.officialFare,
          method: input.method,
          status: 'Paid',
          txRef: `CASH-${row.bookingCode}`,
          collectedByOperatorId: operator.id,
          updatedAt: now,
        });
        await logAudit(
          {
            entityType: 'Payment',
            entityId: payment.id,
            action: 'WALKIN_CHECKOUT_PAID',
            oldValue: { reservationStatus: 'Locked' },
            newValue: {
              stationId: trip.stationId,
              reservationStatus: 'Confirmed',
              seatLabel: seatLabel(row.seatNo),
              amount: decimalToNumber(payment.amount),
              method: payment.method,
              txRef: payment.txRef,
            },
            actorId: operator.id,
            actorRole: 'STATION_OPERATOR',
            channel: 'StationOperatorWeb',
          },
          tx,
        );
      }
      reservations.push(toReservationView({ ...row, status: 'Confirmed', lockedUntil: null }));
      if (payment) {
        payments.push({
          id: payment.id,
          reservationId: row.id,
          amount: decimalToNumber(payment.amount),
          method: payment.method,
          status: payment.status,
          txRef: payment.txRef ?? '',
          collectedByOperatorId: payment.collectedByOperatorId ?? '',
          createdAt: payment.createdAt.toISOString(),
        });
      }
    }

    return {
      ticketNo: reservations[0]!.bookingCode,
      approvalCode: trip.approval?.decision === 'Approved' ? trip.approval.approvalCode : null,
      totalAmountEtb: payments.reduce((sum, p) => sum + p.amount, 0),
      method: input.method,
      reservations,
      payments,
    };
  });
  publishTripChanged(first.tripId);
  return receipt;
}
