import { db } from '../../config/db.js';
import { decimalToNumber } from '../../utils/response.js';

const ON_TIME_GRACE_MS = 15 * 60_000;

/** Seat and money totals for a group of trips. */
export interface Figures {
  departures: number;
  seatsOffered: number;
  seatsSold: number;
  revenueEtb: number;
}

export const emptyFigures = (): Figures => ({
  departures: 0,
  seatsOffered: 0,
  seatsSold: 0,
  revenueEtb: 0,
});

/**
 * Nothing records the moment a vehicle leaves, so an approved trip counts as departed
 * once its planned time has passed. Station and federal reports share this rule and
 * `leftOnTime`, so they always agree.
 */
export function hasDeparted(trip: { status: string; plannedDeparture: Date }, now: Date): boolean {
  if (trip.status === 'Departed' || trip.status === 'Arrived') return true;
  return trip.status === 'Approved' && trip.plannedDeparture.getTime() <= now.getTime();
}

/** The trips among `tripIds` whose driver reported a delay. */
export async function findDelayedTrips(tripIds: string[]): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const delays = await db.orm.public.AuditLog.where({ entityType: 'Trip', action: 'TRIP_DELAY_REPORTED' })
    .where((a) => a.entityId.in(tripIds))
    .all();
  return new Set(delays.map((a) => a.entityId));
}

export function leftOnTime(
  trip: { id: string; plannedDeparture: Date; actualDeparture: Date | null },
  delayed: Set<string>,
): boolean {
  const lateMs = (trip.actualDeparture ?? trip.plannedDeparture).getTime() - trip.plannedDeparture.getTime();
  return !delayed.has(trip.id) && lateMs <= ON_TIME_GRACE_MS;
}

/** Seats and money count once the trip has left. */
export function figuresOf(
  trip: {
    status: string;
    plannedDeparture: Date;
    vehicle: { seatCapacity: number } | null;
    reservations: {
      status: string;
      payment: { status: string; amount: string | number | { toString(): string } } | null;
    }[];
  },
  now: Date,
): Figures {
  const figures = emptyFigures();
  const departed = hasDeparted(trip, now);
  if (departed) {
    figures.departures = 1;
    figures.seatsOffered = trip.vehicle?.seatCapacity ?? 0;
  }
  for (const { status, payment } of trip.reservations) {
    if (departed && status === 'Confirmed') figures.seatsSold += 1;
    if (departed && payment?.status === 'Paid') figures.revenueEtb += decimalToNumber(payment.amount);
  }
  return figures;
}

export function addFigures(total: Figures, extra: Figures): void {
  for (const key of Object.keys(total) as (keyof Figures)[]) {
    total[key] = Math.round((total[key] + extra[key]) * 100) / 100;
  }
}
