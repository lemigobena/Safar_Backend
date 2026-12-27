import { randomUUID } from 'node:crypto';
import { env } from '../../config/env.js';
import { expireSeatLocks } from '../../jobs/seatLock.job.js';
import {
  appendAuditLog,
  store,
  type PaymentEntity,
  type ReservationEntity,
} from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type { CheckoutReservationsInput, HoldSeatsInput } from './reservations.station.schema.js';

function seatLabelToNumber(label: string): number {
  const row = Number(label.slice(0, 2));
  const col = label.slice(2);
  const colIndex = ['A', 'B', 'C', 'D'].indexOf(col);
  return (row - 1) * 4 + (colIndex === -1 ? 0 : colIndex) + 1;
}

export function listReservationsForTrip(tripId: string): ReservationEntity[] {
  expireSeatLocks();
  return store.reservations.filter((r) => r.tripId === tripId);
}

export function holdSeats(
  input: HoldSeatsInput,
  actorId: string,
  nowMs: number = Date.now()
): { lockedUntil: string; reservations: ReservationEntity[] } {
  expireSeatLocks(nowMs);

  const trip = store.trips.find((t) => t.id === input.tripId);
  if (!trip) {
    throw new AppError(404, 'TRIP_NOT_FOUND', `Trip ${input.tripId} not found`);
  }
  if (trip.status === 'Rejected' || trip.status === 'Departed' || trip.status === 'Cancelled') {
    throw new AppError(409, 'TRIP_NOT_BOOKABLE', `Trip ${trip.id} is ${trip.status} and cannot accept bookings`);
  }

  const normalizedSeats = Array.from(new Set(input.seats));

  // Conflict check across all active (Locked or Confirmed) reservations on this trip
  const conflictingSeats = normalizedSeats.filter((seatLabel) =>
    store.reservations.some(
      (r) =>
        r.tripId === trip.id &&
        r.seatLabel === seatLabel &&
        (r.status === 'Locked' || r.status === 'Confirmed')
    )
  );

  if (conflictingSeats.length > 0) {
    throw new AppError(
      409,
      'SEAT_CONFLICT',
      `Seat(s) already locked or occupied: ${conflictingSeats.join(', ')}`,
      { conflictingSeats }
    );
  }

  const lockedUntil = new Date(nowMs + env.SEAT_LOCK_TTL_MINUTES * 60_000).toISOString();
  const created: ReservationEntity[] = [];

  for (const seatLabel of normalizedSeats) {
    const reservation: ReservationEntity = {
      id: randomUUID(),
      tripId: trip.id,
      seatNo: seatLabelToNumber(seatLabel),
      seatLabel,
      walkInName: input.walkInName,
      walkInPhone: input.walkInPhone,
      bookingCode: `TKT-2026-${store.ticketSeq++}`,
      channel: 'WalkIn',
      status: 'Locked',
      lockedUntil,
      createdAt: new Date(nowMs).toISOString(),
    };
    store.reservations.push(reservation);
    created.push(reservation);

    appendAuditLog({
      entityType: 'Reservation',
      entityId: reservation.id,
      action: 'SEAT_LOCKED',
      oldValue: null,
      newValue: {
        tripId: trip.id,
        seatLabel,
        bookingCode: reservation.bookingCode,
        lockedUntil,
      },
      actorId,
      actorRole: 'STATION_OPERATOR',
      channel: 'StationOperatorWeb',
    });
  }

  return { lockedUntil, reservations: created };
}

export function checkoutReservations(
  input: CheckoutReservationsInput,
  actorId: string,
  nowMs: number = Date.now()
): {
  ticketNo: string;
  approvalCode: string | null;
  totalAmountEtb: number;
  method: string;
  reservations: ReservationEntity[];
  payments: PaymentEntity[];
} {
  expireSeatLocks(nowMs);

  const targets = input.reservationIds.map((id) => {
    const res = store.reservations.find((r) => r.id === id);
    if (!res) {
      throw new AppError(404, 'RESERVATION_NOT_FOUND', `Reservation ${id} not found`);
    }
    return res;
  });

  const expired = targets.filter((r) => r.status === 'Expired' || r.status === 'Cancelled');
  if (expired.length > 0) {
    throw new AppError(
      409,
      'LOCK_EXPIRED',
      `Seat lock expired for: ${expired.map((r) => r.seatLabel).join(', ')}`,
      { expiredSeats: expired.map((r) => r.seatLabel) }
    );
  }

  const tripId = targets[0]?.tripId;
  const trip = store.trips.find((t) => t.id === tripId);
  if (!trip) {
    throw new AppError(404, 'TRIP_NOT_FOUND', `Trip ${tripId ?? ''} not found`);
  }

  const payments: PaymentEntity[] = [];
  let totalAmountEtb = 0;

  for (const res of targets) {
    if (res.status === 'Confirmed') {
      const existingPay = store.payments.find((p) => p.reservationId === res.id);
      if (existingPay) {
        payments.push(existingPay);
        totalAmountEtb += existingPay.amount;
      }
      continue;
    }

    res.status = 'Confirmed';
    res.lockedUntil = null;
    trip.bookedSeats = Math.min(trip.capacity, trip.bookedSeats + 1);
    trip.walkInBookings += 1;

    const payment: PaymentEntity = {
      id: randomUUID(),
      reservationId: res.id,
      amount: trip.fareEtb,
      method: input.method,
      status: 'Paid',
      txRef: `CASH-${res.bookingCode}`,
      collectedByOperatorId: actorId,
      createdAt: new Date(nowMs).toISOString(),
    };
    store.payments.push(payment);
    payments.push(payment);
    totalAmountEtb += payment.amount;

    appendAuditLog({
      entityType: 'Payment',
      entityId: payment.id,
      action: 'WALKIN_CHECKOUT_PAID',
      oldValue: { reservationStatus: 'Locked' },
      newValue: {
        reservationStatus: 'Confirmed',
        seatLabel: res.seatLabel,
        amount: payment.amount,
        method: payment.method,
        txRef: payment.txRef,
      },
      actorId,
      actorRole: 'STATION_OPERATOR',
      channel: 'StationOperatorWeb',
    });
  }

  return {
    ticketNo: targets[0]?.bookingCode ?? `TKT-2026-${store.ticketSeq}`,
    approvalCode: trip.approvalCode ?? null,
    totalAmountEtb,
    method: input.method,
    reservations: targets,
    payments,
  };
}
