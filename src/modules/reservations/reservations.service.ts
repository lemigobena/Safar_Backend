import crypto from 'node:crypto';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { publishTripChanged } from '../../realtime/liveEvents.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { DbTx } from '../audit/audit.service.js';
import type {
  HoldReservationInput,
  ReleaseReservationInput,
} from './reservations.schema.js';

export const BOOKABLE_TRIP_STATUSES = new Set(['Announced', 'Boarding', 'Delayed']);
const BOOKING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateBookingCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    const byte = bytes[i] ?? 0;
    code += BOOKING_CODE_ALPHABET[byte % BOOKING_CODE_ALPHABET.length];
  }
  return `SFR-${code}`;
}

export async function generateUniqueBookingCode(tx: DbTx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = generateBookingCode();
    const existing = await tx.orm.public.Reservation.where({
      bookingCode: candidate,
    }).first();
    if (!existing) return candidate;
  }
  throw new Error('Failed to generate unique booking code after 10 attempts');
}

export function isReservationLockExpired(
  reservation: { status: string; lockedUntil: Date | null },
  now: Date = new Date(),
): boolean {
  if (reservation.status === 'Expired') return true;
  if (reservation.status === 'Locked') {
    return (
      reservation.lockedUntil !== null &&
      reservation.lockedUntil.getTime() <= now.getTime()
    );
  }
  return false;
}

export interface HoldActor {
  id: string;
  role: string;
}

export async function holdSeatCore(
  tx: DbTx,
  params: {
    tripId: string;
    seatNo?: number;
    passengerId: string | null;
    walkInPhone?: string | null;
    walkInName?: string | null;
    channel: 'Web' | 'Mobile' | 'USSD';
    actor: HoldActor;
  },
) {
  const now = new Date();
  const ttlMinutes = env.SEAT_LOCK_TTL_MINUTES;
  const lockedUntil = new Date(now.getTime() + ttlMinutes * 60_000);

  // Lock the parent Trip row so concurrent seat holds serialize cleanly.
  const lockedTrip = await tx.orm.public.Trip.where({ id: params.tripId })
    .forUpdate()
    .first();

  if (!lockedTrip) {
    throw Errors.notFound('TRIP_NOT_FOUND', 'Trip not found');
  }

  if (!BOOKABLE_TRIP_STATUSES.has(lockedTrip.status)) {
    throw Errors.conflict(
      'TRIP_NOT_BOOKABLE',
      `Trip cannot be booked in status '${lockedTrip.status}'`,
      { status: lockedTrip.status },
    );
  }

  const trip = await tx.orm.public.Trip.where({ id: params.tripId })
    .include('route', (r) =>
      r.include('originStation').include('destinationStation'),
    )
    .include('vehicle')
    .first();

  if (!trip || !trip.route || !trip.vehicle) {
    throw Errors.notFound('TRIP_NOT_FOUND', 'Trip metadata not found');
  }

  const capacity = trip.vehicle.seatCapacity;
  const allTripReservations = await tx.orm.public.Reservation.where({
    tripId: params.tripId,
  }).all();

  const occupiedSeats = new Map<
    number,
    { status: 'Confirmed' | 'Locked'; lockedUntil: Date | null; passengerId: string | null }
  >();

  for (const res of allTripReservations) {
    if (res.status === 'Locked' && isReservationLockExpired(res, now)) {
      await tx.orm.public.Reservation.where({ id: res.id }).update({
        status: 'Expired',
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Reservation',
          entityId: res.id,
          action: 'RESERVATION_EXPIRED',
          oldValue: { status: 'Locked', lockedUntil: res.lockedUntil?.toISOString() ?? null },
          newValue: { status: 'Expired' },
          actorId: 'seat-lock-lazy-expiry',
          actorRole: 'SYSTEM',
          channel: res.channel,
        },
        tx,
      );
      continue;
    }

    if (res.status === 'Confirmed') {
      occupiedSeats.set(res.seatNo, {
        status: 'Confirmed',
        lockedUntil: null,
        passengerId: res.passengerId,
      });
    } else if (res.status === 'Locked') {
      const existing = occupiedSeats.get(res.seatNo);
      if (existing?.status !== 'Confirmed') {
        occupiedSeats.set(res.seatNo, {
          status: 'Locked',
          lockedUntil: res.lockedUntil,
          passengerId: res.passengerId,
        });
      }
    }
  }

  let selectedSeatNo = params.seatNo;
  if (selectedSeatNo === undefined) {
    for (let seat = 1; seat <= capacity; seat += 1) {
      if (!occupiedSeats.has(seat)) {
        selectedSeatNo = seat;
        break;
      }
    }
    if (selectedSeatNo === undefined) {
      throw Errors.conflict('TRIP_SOLD_OUT', 'No seats are currently available on this trip');
    }
  } else {
    if (selectedSeatNo < 1 || selectedSeatNo > capacity) {
      throw Errors.badRequest(
        'INVALID_SEAT_NUMBER',
        `Seat number must be between 1 and ${capacity}`,
        { seatNo: selectedSeatNo, seatCapacity: capacity },
      );
    }

    const conflict = occupiedSeats.get(selectedSeatNo);
    if (conflict) {
      if (conflict.status === 'Confirmed') {
        throw Errors.conflict(
          'SEAT_ALREADY_BOOKED',
          `Seat ${selectedSeatNo} is already booked`,
          { tripId: params.tripId, seatNo: selectedSeatNo },
        );
      }

      const isMine =
        params.passengerId !== null && conflict.passengerId === params.passengerId;
      throw Errors.conflict(
        'SEAT_ALREADY_LOCKED',
        `Seat ${selectedSeatNo} is currently held by ${isMine ? 'you' : 'another passenger'}`,
        {
          tripId: params.tripId,
          seatNo: selectedSeatNo,
          lockedUntil: conflict.lockedUntil?.toISOString() ?? null,
          isMine,
        },
      );
    }
  }

  const bookingCode = await generateUniqueBookingCode(tx);

  const created = await tx.orm.public.Reservation.create({
    tripId: params.tripId,
    passengerId: params.passengerId,
    walkInName: params.walkInName ?? null,
    walkInPhone: params.walkInPhone ?? null,
    seatNo: selectedSeatNo,
    bookingCode,
    channel: params.channel,
    status: 'Locked',
    lockedUntil,
    updatedAt: now,
  });

  await logAudit(
    {
      entityType: 'Reservation',
      entityId: created.id,
      action: 'RESERVATION_HELD',
      newValue: {
        tripId: created.tripId,
        seatNo: created.seatNo,
        bookingCode: created.bookingCode,
        status: created.status,
        lockedUntil: lockedUntil.toISOString(),
      },
      actorId: params.actor.id,
      actorRole: params.actor.role,
      channel: params.channel,
    },
    tx,
  );

  return {
    reservation: {
      id: created.id,
      tripId: created.tripId,
      passengerId: created.passengerId,
      seatNo: created.seatNo,
      bookingCode: created.bookingCode,
      channel: created.channel,
      status: created.status,
      lockedUntil: lockedUntil.toISOString(),
      createdAt: created.createdAt.toISOString(),
    },
    expiresInSeconds: ttlMinutes * 60,
    fareEtb: decimalToNumber(trip.route.officialFare),
    trip: {
      id: trip.id,
      origin: trip.route.originStation?.city ?? '',
      destination: trip.route.destinationStation?.city ?? '',
      plannedDeparture: trip.plannedDeparture.toISOString(),
      plateNo: trip.vehicle.plateNo,
    },
  };
}

export async function holdSeatForPassenger(
  input: HoldReservationInput,
  passengerId: string,
) {
  const held = await db.transaction(async (tx) =>
    holdSeatCore(tx, {
      tripId: input.tripId,
      seatNo: input.seatNo,
      passengerId,
      channel: input.channel,
      actor: { id: passengerId, role: 'PASSENGER' },
    }),
  );
  publishTripChanged(input.tripId);
  return held;
}

export async function releaseReservationForPassenger(
  input: ReleaseReservationInput,
  passengerId: string,
) {
  const now = new Date();

  const released = await db.transaction(async (tx) => {
    const query = input.reservationId
      ? tx.orm.public.Reservation.where({ id: input.reservationId })
      : tx.orm.public.Reservation.where({ bookingCode: input.bookingCode! });

    const reservation = await query.forUpdate().first();
    if (!reservation) {
      throw Errors.notFound('RESERVATION_NOT_FOUND', 'Reservation not found');
    }

    if (reservation.passengerId !== passengerId) {
      throw Errors.forbidden(
        'RESERVATION_ACCESS_DENIED',
        'You can only release your own reservations',
      );
    }

    if (reservation.status === 'Confirmed') {
      throw Errors.conflict(
        'RESERVATION_ALREADY_CONFIRMED',
        'Confirmed tickets cannot be released via seat hold release',
      );
    }

    if (reservation.status === 'Cancelled') {
      return {
        alreadyReleased: true,
        reservation: {
          id: reservation.id,
          bookingCode: reservation.bookingCode,
          tripId: reservation.tripId,
          seatNo: reservation.seatNo,
          status: reservation.status,
          lockedUntil: null,
        },
      };
    }

    if (isReservationLockExpired(reservation, now)) {
      if (reservation.status !== 'Expired') {
        await tx.orm.public.Reservation.where({ id: reservation.id }).update({
          status: 'Expired',
          updatedAt: now,
        });

        await logAudit(
          {
            entityType: 'Reservation',
            entityId: reservation.id,
            action: 'RESERVATION_EXPIRED',
            oldValue: {
              status: reservation.status,
              lockedUntil: reservation.lockedUntil?.toISOString() ?? null,
            },
            newValue: { status: 'Expired' },
            actorId: 'seat-lock-lazy-expiry',
            actorRole: 'SYSTEM',
            channel: reservation.channel,
          },
          tx,
        );
      }

      throw Errors.gone(
        'RESERVATION_LOCK_EXPIRED',
        'Seat lock has expired. Please select a seat again.',
        {
          reservationId: reservation.id,
          bookingCode: reservation.bookingCode,
          expiredAt: reservation.lockedUntil?.toISOString() ?? null,
        },
      );
    }

    const updated = await tx.orm.public.Reservation.where({
      id: reservation.id,
    }).update({
      status: 'Cancelled',
      lockedUntil: null,
      updatedAt: now,
    });

    await logAudit(
      {
        entityType: 'Reservation',
        entityId: reservation.id,
        action: 'RESERVATION_RELEASED',
        oldValue: {
          status: reservation.status,
          lockedUntil: reservation.lockedUntil?.toISOString() ?? null,
        },
        newValue: { status: 'Cancelled', lockedUntil: null },
        actorId: passengerId,
        actorRole: 'PASSENGER',
        channel: reservation.channel,
      },
      tx,
    );

    return {
      alreadyReleased: false,
      reservation: {
        id: updated?.id ?? reservation.id,
        bookingCode: reservation.bookingCode,
        tripId: reservation.tripId,
        seatNo: reservation.seatNo,
        status: 'Cancelled' as const,
        lockedUntil: null,
      },
    };
  });
  publishTripChanged(released.reservation.tripId);
  return released;
}
