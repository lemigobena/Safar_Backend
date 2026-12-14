import { db } from '../../config/db.js';
import { decimalToNumber, Errors } from '../../utils/response.js';

const STATION_MOL_FEE_RATE = 0.1;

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
  grossFaresEtb: number;
  mobileMoneyPax: number;
  mobileMoneyEtb: number;
  walkInCashPax: number;
  walkInCashEtb: number;
  stationFeeRate: number;
  stationFeeEtb: number;
  netDriverPayoutEtb: number;
  cashHandoverEtb: number;
  settlementStatus: 'SETTLED' | 'PENDING';
  settlement: {
    id: string;
    settledAmountEtb: number;
    settledAt: string;
    verifiedByOperatorName: string | null;
  } | null;
}

function roundEtb(value: number): number {
  return Math.round(value * 100) / 100;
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
  reservations: Array<{
    status: string;
    channel: string;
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
  let mobileMoneyPax = 0;
  let mobileMoneyEtb = 0;
  let walkInCashPax = 0;
  let walkInCashEtb = 0;

  for (const res of trip.reservations) {
    if (res.status !== 'Confirmed') continue;
    const payment = res.payment;
    if (payment && payment.status !== 'Paid') continue;

    paidPassengers += 1;
    const amount = payment ? decimalToNumber(payment.amount) : officialFareEtb;

    if (payment?.method === 'OperatorCash' || res.channel === 'WalkIn') {
      walkInCashPax += 1;
      walkInCashEtb += amount;
    } else {
      mobileMoneyPax += 1;
      mobileMoneyEtb += amount;
    }
  }

  const grossFaresEtb = roundEtb(mobileMoneyEtb + walkInCashEtb);
  const stationFeeEtb = roundEtb(grossFaresEtb * STATION_MOL_FEE_RATE);
  const netDriverPayoutEtb = roundEtb(grossFaresEtb - stationFeeEtb);
  const cashHandoverEtb = roundEtb(walkInCashEtb - stationFeeEtb);

  const sortedSettlements = [...trip.settlements].sort(
    (a, b) => b.settledAt.getTime() - a.settledAt.getTime(),
  );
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
    grossFaresEtb,
    mobileMoneyPax,
    mobileMoneyEtb: roundEtb(mobileMoneyEtb),
    walkInCashPax,
    walkInCashEtb: roundEtb(walkInCashEtb),
    stationFeeRate: STATION_MOL_FEE_RATE,
    stationFeeEtb,
    netDriverPayoutEtb,
    cashHandoverEtb,
    settlementStatus: latestSettlement ? 'SETTLED' : 'PENDING',
    settlement: latestSettlement
      ? {
          id: latestSettlement.id,
          settledAmountEtb: decimalToNumber(latestSettlement.amount),
          settledAt: latestSettlement.settledAt.toISOString(),
          verifiedByOperatorName: latestSettlement.operator?.name ?? null,
        }
      : null,
  };
}

export async function getDriverSettlements(driverId: string) {
  const trips = await db.orm.public.Trip.where({ driverId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('station')
    .include('vehicle')
    .include('reservations', (res) => res.include('payment'))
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

  let totalNetPayoutEtb = 0;
  let totalSettledEtb = 0;
  let settledTripsCount = 0;
  let pendingTripsCount = 0;

  for (const item of settlements) {
    totalNetPayoutEtb += item.netDriverPayoutEtb;
    if (item.settlementStatus === 'SETTLED' && item.settlement) {
      settledTripsCount += 1;
      totalSettledEtb += item.settlement.settledAmountEtb;
    } else {
      pendingTripsCount += 1;
    }
  }

  return {
    summary: {
      totalNetPayoutEtb: roundEtb(totalNetPayoutEtb),
      totalSettledEtb: roundEtb(totalSettledEtb),
      settledTripsCount,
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
    .include('reservations', (res) => res.include('payment'))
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
