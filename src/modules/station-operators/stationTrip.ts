import { db } from '../../config/db.js';
import {
  formatEthiopianDateTime,
  getEthiopianDate,
  getEthiopianDayBounds,
} from '../../utils/ethiopianTime.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import type { DbExecutor, DbTx } from '../audit/audit.service.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type FlagResolution = 'open' | 'resolved' | 'escalated';

/** The trip as the station web apps show it. */
export interface StationTripView {
  id: string;
  routeId: string;
  route: string;
  origin: string;
  destination: string;
  bay: string;
  stationId: string;
  driverId: string;
  driverName: string;
  driverNid: string;
  plateNo: string;
  licenseNo: string;
  licenseExpiry: string;
  licenseValid: boolean;
  plannedDeparture: string;
  capacity: number;
  bookedSeats: number;
  appBookings: number;
  walkInBookings: number;
  fareEtb: number;
  status: string;
  isFlagged: boolean;
  flagResolution?: FlagResolution;
  correctionId?: string;
  approvalCode?: string;
  holdCode?: string;
  rejectionReason?: string;
  settlementStatus: 'Settled' | 'Pending';
  settlementVoucher?: string;
  settledAt?: string;
  settledBy?: string;
}

export function loadStationTrips(executor: DbExecutor = db) {
  return executor.orm.public.Trip.include('route', (r) =>
    r.include('originStation').include('destinationStation'),
  )
    .include('driver')
    .include('vehicle')
    .include('approval')
    .include('flags')
    .include('settlements', (s) => s.include('operator'))
    .include('reservations', (r) => r.include('payment'));
}

export type StationTripRow = Awaited<ReturnType<ReturnType<typeof loadStationTrips>['all']>>[number];

export function loadTripsOfDay(stationId: string, now: Date) {
  const { start, end } = getEthiopianDayBounds(getEthiopianDate(now));
  return loadStationTrips()
    .where({ stationId })
    .where((t) => t.plannedDeparture.gte(start))
    .where((t) => t.plannedDeparture.lt(end))
    .orderBy((t) => t.plannedDeparture.asc())
    .all();
}

/** "14:30" today, "Dec 30, 14:30" on any other day, always in Ethiopian time. */
export function timeLabel(date: Date, now: Date): string {
  const [day = '', time = ''] = formatEthiopianDateTime(date).split(' ');
  if (day === getEthiopianDate(now)) return time;
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(8)}, ${time}`;
}

export function routeLabel(route: {
  originStation: { city: string } | null;
  destinationStation: { city: string } | null;
}): string {
  const short = (city = '') => city.replace(/\s+Ababa$/i, '');
  return `${short(route.originStation?.city)}–${short(route.destinationStation?.city)}`;
}

/** The newest flag decides; a flagged trip without a flag record is still open. */
export function latestFlag<T extends { createdAt: Date }>(flags: readonly T[]): T | null {
  return flags.reduce<T | null>((a, b) => (a && a.createdAt >= b.createdAt ? a : b), null);
}

export function flagReason(trip: {
  approval: { decision: string; reason: string | null } | null;
  delayOrCancelNote: string | null;
}): string | null {
  return (trip.approval?.decision === 'Rejected' ? trip.approval.reason : null) ?? trip.delayOrCancelNote;
}

export function bookingsOf(trip: { reservations: readonly { status: string; channel: string }[] }) {
  const confirmed = trip.reservations.filter((r) => r.status === 'Confirmed');
  const walkIn = confirmed.filter((r) => r.channel === 'WalkIn').length;
  return { total: confirmed.length, walkIn, app: confirmed.length - walkIn };
}

export function toStationTrip(trip: StationTripRow, now: Date): StationTripView {
  const { driver, vehicle, approval } = trip;
  const route = trip.route!;
  const bookings = bookingsOf(trip);
  const flag = latestFlag(trip.flags);
  const isFlagged = trip.isFlagged || flag !== null;
  const reason = isFlagged || trip.status === 'Rejected' ? flagReason(trip) : null;
  const settlement = trip.settlements[0];
  const [expiryYear, expiryMonth] = getEthiopianDate(driver.licenseExpiry).split('-');

  return {
    id: trip.id,
    routeId: trip.routeId,
    route: routeLabel(route),
    origin: route.originStation.city,
    destination: route.destinationStation.city,
    // Nothing records the bay yet.
    bay: '—',
    stationId: trip.stationId,
    driverId: trip.driverId,
    driverName: driver.name,
    driverNid: driver.nationalId,
    plateNo: vehicle.plateNo,
    licenseNo: driver.licenseNo,
    licenseExpiry: `${MONTHS[Number(expiryMonth) - 1]} ${expiryYear}`,
    licenseValid: driver.licenseExpiry.getTime() > now.getTime(),
    plannedDeparture: timeLabel(trip.plannedDeparture, now),
    capacity: vehicle.seatCapacity,
    bookedSeats: bookings.total,
    appBookings: bookings.app,
    walkInBookings: bookings.walkIn,
    fareEtb: decimalToNumber(route.officialFare),
    status: trip.status,
    isFlagged,
    ...(isFlagged ? { flagResolution: flag?.status ?? 'open' } : {}),
    ...(flag?.reviewedAt ? { correctionId: flag.id } : {}),
    ...(approval?.decision === 'Approved' ? { approvalCode: approval.approvalCode } : {}),
    ...(approval?.decision === 'Rejected' ? { holdCode: approval.approvalCode } : {}),
    ...(reason ? { rejectionReason: reason } : {}),
    settlementStatus: settlement ? 'Settled' : 'Pending',
    ...(settlement?.voucherNo ? { settlementVoucher: settlement.voucherNo } : {}),
    ...(settlement
      ? { settledAt: `${timeLabel(settlement.settledAt, now)} EAT`, settledBy: settlement.operator.name }
      : {}),
  };
}

export function assertOwnTrip(stationId: string | undefined, trip: { stationId: string }): void {
  if (!stationId || trip.stationId !== stationId) {
    throw Errors.forbidden('STATION_SCOPE_VIOLATION', 'This trip belongs to another departure station');
  }
}

/** Locks the trip so approvals, bookings and payouts for it happen one at a time. */
export async function lockOwnTrip(
  tx: DbTx,
  tripId: string,
  stationId: string | undefined,
): Promise<StationTripRow> {
  const locked = await tx.orm.public.Trip.where({ id: tripId }).forUpdate().first();
  if (!locked) throw Errors.notFound('TRIP_NOT_FOUND', `Trip ${tripId} not found`);
  assertOwnTrip(stationId, locked);
  return (await loadStationTrips(tx).where({ id: tripId }).first())!;
}
