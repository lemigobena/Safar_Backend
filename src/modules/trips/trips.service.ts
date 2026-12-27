import { db } from '../../config/db.js';
import { decimalToNumber, Errors } from '../../utils/response.js';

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
    },
    seats,
  };
}
