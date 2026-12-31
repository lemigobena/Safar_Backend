import { decimalToNumber } from '../../utils/response.js';

/** Totals for a group of trips. Station and federal reports share these rules, so they always agree. */
export interface Figures {
  departures: number;
  interRegional: number;
  seatsOffered: number;
  seatsSold: number;
  revenueEtb: number;
  refunds: number;
  refundedEtb: number;
}

export const emptyFigures = (): Figures => ({
  departures: 0,
  interRegional: 0,
  seatsOffered: 0,
  seatsSold: 0,
  revenueEtb: 0,
  refunds: 0,
  refundedEtb: 0,
});

/**
 * Nothing records the moment a vehicle leaves, so an approved trip counts as departed
 * once its planned time has passed.
 */
export function hasDeparted(trip: { status: string; plannedDeparture: Date }, now: Date): boolean {
  if (trip.status === 'Departed' || trip.status === 'Arrived') return true;
  return trip.status === 'Approved' && trip.plannedDeparture.getTime() <= now.getTime();
}

/** Seats and money count once the trip has left; refunds count even when it was cancelled. */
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
  isInterRegional = false,
): Figures {
  const figures = emptyFigures();
  const departed = hasDeparted(trip, now);
  if (departed) {
    figures.departures = 1;
    figures.interRegional = isInterRegional ? 1 : 0;
    figures.seatsOffered = trip.vehicle?.seatCapacity ?? 0;
  }
  for (const { status, payment } of trip.reservations) {
    if (departed && status === 'Confirmed') figures.seatsSold += 1;
    if (!payment) continue;
    if (departed && payment.status === 'Paid') figures.revenueEtb += decimalToNumber(payment.amount);
    if (payment.status === 'RefundPending' || payment.status === 'Refunded') {
      figures.refunds += 1;
      figures.refundedEtb += decimalToNumber(payment.amount);
    }
  }
  return figures;
}

export function addFigures(total: Figures, extra: Figures): void {
  for (const key of Object.keys(total) as (keyof Figures)[]) {
    total[key] = Math.round((total[key] + extra[key]) * 100) / 100;
  }
}
