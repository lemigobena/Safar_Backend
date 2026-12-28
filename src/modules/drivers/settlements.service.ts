import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import type { Models } from '../../generated/prisma/contract.d.js';
import { splitFares } from '../../utils/driverTax.js';
import { decimalToNumber, Errors } from '../../utils/response.js';

const SETTLEMENT_ACTIVE_TRIP_STATUSES: readonly Models.public_Trip['status'][] = [
  'Announced',
  'Boarding',
  'Approved',
  'Departed',
  'Arrived',
  'Delayed',
];

export interface TripSettlementLedger {
  tripId: string;
  origin: string;
  destination: string;
  routeLabel: string;
  stationName: string;
  plateNo: string;
  plannedDeparture: string;
  tripStatus: string;
  officialFareEtb: number;
  paidPassengers: number;
  unpaidPassengers: number;
  grossFaresEtb: number;
  mobileMoneyPax: number;
  mobileMoneyEtb: number;
  walkInCashPax: number;
  walkInCashEtb: number;
  taxPercent: number;
  taxEtb: number;
  /** What the driver receives: the fares after tax. */
  netDriverPayoutEtb: number;
  cashHandoverEtb: number;
  settledTotalEtb: number;
  outstandingEtb: number;
  /** Whether the station approved the trip; the money is sent after that. */
  isApproved: boolean;
  settlementStatus: 'SETTLED' | 'PARTIAL' | 'PENDING';
  settlement: {
    id: string;
    settledAmountEtb: number;
    settledAt: string;
    verifiedByOperatorName: string | null;
  } | null;
  /** Every payment the station made for this trip, newest first. */
  payments: Array<{ id: string; amountEtb: number; paidAt: string }>;
}

function toCents(etb: number): number {
  return Math.round(etb * 100);
}

function fromCents(cents: number): number {
  return cents / 100;
}

function buildTripSettlementLedger(trip: {
  id: string;
  plannedDeparture: Date;
  status: string;
  route: {
    officialFare: string | number | { toString(): string };
    originStation: { city: string } | null;
    destinationStation: { city: string } | null;
  } | null;
  station: { name: string } | null;
  vehicle: { plateNo: string } | null;
  approval: { decision: string } | null;
  reservations: Array<{
    status: string;
    payment: {
      amount: string | number | { toString(): string };
      method: string;
      status: string;
    } | null;
  }>;
  settlements: Array<{
    id: string;
    amount: string | number | { toString(): string };
    settledAt: Date;
    operator: { name: string } | null;
  }>;
}): TripSettlementLedger | null {
  const route = trip.route;
  const station = trip.station;
  const vehicle = trip.vehicle;
  if (!route || !station || !vehicle || !route.originStation || !route.destinationStation) {
    return null;
  }

  const officialFareEtb = decimalToNumber(route.officialFare);
  let paidPassengers = 0;
  let unpaidPassengers = 0;
  let mobileMoneyPax = 0;
  let mobileMoneyCents = 0;
  let walkInCashPax = 0;
  let walkInCashCents = 0;

  if (trip.status !== 'Cancelled' && trip.status !== 'Rejected') {
    for (const res of trip.reservations) {
      if (res.status !== 'Confirmed') continue;
      const payment = res.payment;

      if (payment && (payment.status === 'RefundPending' || payment.status === 'Refunded')) {
        continue;
      }

      if (!payment || payment.status !== 'Paid') {
        unpaidPassengers += 1;
        continue;
      }

      paidPassengers += 1;
      const amountCents = toCents(decimalToNumber(payment.amount));

      if (payment.method === 'OperatorCash') {
        walkInCashPax += 1;
        walkInCashCents += amountCents;
      } else {
        mobileMoneyPax += 1;
        mobileMoneyCents += amountCents;
      }
    }
  }

  const grossFaresCents = mobileMoneyCents + walkInCashCents;
  const { taxCents, driverCents: netDriverPayoutCents } = splitFares(grossFaresCents);
  const cashHandoverCents = walkInCashCents;

  let settledTotalCents = 0;
  for (const s of trip.settlements) {
    settledTotalCents += toCents(decimalToNumber(s.amount));
  }

  const outstandingCents = Math.max(0, netDriverPayoutCents - settledTotalCents);

  let settlementStatus: TripSettlementLedger['settlementStatus'];
  if (trip.settlements.length === 0) {
    settlementStatus = 'PENDING';
  } else if (settledTotalCents < netDriverPayoutCents) {
    settlementStatus = 'PARTIAL';
  } else {
    settlementStatus = 'SETTLED';
  }

  const sortedSettlements = [...trip.settlements].sort((a, b) => {
    const timeDiff = b.settledAt.getTime() - a.settledAt.getTime();
    if (timeDiff !== 0) return timeDiff;
    return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
  });
  const latestSettlement = sortedSettlements[0] ?? null;

  return {
    tripId: trip.id,
    origin: route.originStation.city,
    destination: route.destinationStation.city,
    routeLabel: `${route.originStation.city} → ${route.destinationStation.city}`,
    stationName: station.name,
    plateNo: vehicle.plateNo,
    plannedDeparture: trip.plannedDeparture.toISOString(),
    tripStatus: trip.status,
    officialFareEtb,
    paidPassengers,
    unpaidPassengers,
    grossFaresEtb: fromCents(grossFaresCents),
    mobileMoneyPax,
    mobileMoneyEtb: fromCents(mobileMoneyCents),
    walkInCashPax,
    walkInCashEtb: fromCents(walkInCashCents),
    taxPercent: env.DRIVER_TAX_PERCENT,
    taxEtb: fromCents(taxCents),
    netDriverPayoutEtb: fromCents(netDriverPayoutCents),
    cashHandoverEtb: fromCents(cashHandoverCents),
    settledTotalEtb: fromCents(settledTotalCents),
    outstandingEtb: fromCents(outstandingCents),
    isApproved: trip.approval?.decision === 'Approved',
    settlementStatus,
    settlement: latestSettlement
      ? {
          id: latestSettlement.id,
          settledAmountEtb: fromCents(toCents(decimalToNumber(latestSettlement.amount))),
          settledAt: latestSettlement.settledAt.toISOString(),
          verifiedByOperatorName: latestSettlement.operator?.name ?? null,
        }
      : null,
    payments: sortedSettlements.map((s) => ({
      id: s.id,
      amountEtb: fromCents(toCents(decimalToNumber(s.amount))),
      paidAt: s.settledAt.toISOString(),
    })),
  };
}

export async function getDriverSettlements(driverId: string) {
  const trips = await db.orm.public.Trip.where({ driverId })
    .where((t) => t.status.in(SETTLEMENT_ACTIVE_TRIP_STATUSES))
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('approval')
    .include('reservations', (res) =>
      res.where({ status: 'Confirmed' }).include('payment'),
    )
    .include('settlements', (s) => s.include('operator'))
    .orderBy((t) => t.plannedDeparture.desc())
    .all();

  const settlements: TripSettlementLedger[] = [];
  for (const trip of trips) {
    if (trip.status === 'Cancelled' || trip.status === 'Rejected') continue;
    const ledger = buildTripSettlementLedger(trip);
    if (ledger) {
      settlements.push(ledger);
    }
  }

  let totalGrossCents = 0;
  let totalTaxCents = 0;
  let totalNetPayoutCents = 0;
  let totalSettledCents = 0;
  let totalOutstandingCents = 0;
  let settledTripsCount = 0;
  let partialTripsCount = 0;
  let pendingTripsCount = 0;

  for (const item of settlements) {
    totalGrossCents += toCents(item.grossFaresEtb);
    totalTaxCents += toCents(item.taxEtb);
    totalNetPayoutCents += toCents(item.netDriverPayoutEtb);
    totalSettledCents += toCents(item.settledTotalEtb);
    totalOutstandingCents += toCents(item.outstandingEtb);
    if (item.settlementStatus === 'SETTLED') {
      settledTripsCount += 1;
    } else if (item.settlementStatus === 'PARTIAL') {
      partialTripsCount += 1;
    } else {
      pendingTripsCount += 1;
    }
  }

  return {
    summary: {
      totalGrossEtb: fromCents(totalGrossCents),
      totalTaxEtb: fromCents(totalTaxCents),
      totalNetPayoutEtb: fromCents(totalNetPayoutCents),
      totalSettledEtb: fromCents(totalSettledCents),
      totalOutstandingEtb: fromCents(totalOutstandingCents),
      settledTripsCount,
      partialTripsCount,
      pendingTripsCount,
    },
    settlements,
  };
}

export async function getDriverTripSettlement(driverId: string, tripId: string) {
  const trip = await db.orm.public.Trip.where({ id: tripId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('approval')
    .include('reservations', (res) =>
      res.where({ status: 'Confirmed' }).include('payment'),
    )
    .include('settlements', (s) => s.include('operator'))
    .first();

  if (!trip) {
    throw Errors.notFound('TRIP_NOT_FOUND', 'Trip not found');
  }

  if (trip.driverId !== driverId) {
    throw Errors.forbidden(
      'TRIP_FORBIDDEN',
      'Drivers can only view settlements for their own trips',
    );
  }

  const ledger = buildTripSettlementLedger(trip);
  if (!ledger) {
    throw Errors.notFound('TRIP_RELATIONS_MISSING', 'Trip route or station data missing');
  }

  return ledger;
}
