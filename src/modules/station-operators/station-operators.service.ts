import { randomUUID } from 'node:crypto';
import { appendAuditLog, store, type SettlementEntity } from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type { CreateSettlementInput } from './station-operators.schema.js';

const GATE_LEVY_ETB = 150;
const COMMISSION_RATE = 0.05;

export function getOperatorDashboard(stationId?: string) {
  const trips = stationId
    ? store.trips.filter((t) => t.stationId === stationId)
    : store.trips;

  const departuresToday = trips.length;
  const pendingApprovals = trips.filter((t) => t.status === 'Announced').length;
  const approvedCount = trips.filter((t) => t.status === 'Approved' || t.status === 'Boarding').length;
  const flaggedCount = trips.filter((t) => t.isFlagged || t.status === 'Rejected').length;
  const todayRevenueEtb = trips
    .filter((t) => t.settlementStatus === 'Settled')
    .reduce((sum, t) => sum + t.bookedSeats * t.fareEtb, 0);

  return {
    stationId: stationId ?? 'stn-mercato-01',
    stationName: 'Mercato Station',
    shift: '06:00 - 18:00 EAT',
    kpis: {
      departuresToday,
      pendingApprovals,
      approvedCount,
      flaggedCount,
      todayRevenueEtb,
      totalBookedSeats: trips.reduce((sum, t) => sum + t.bookedSeats, 0),
    },
    queue: trips,
  };
}

export function listSettlements() {
  return store.settlements;
}

export function createDailySettlement(
  input: CreateSettlementInput,
  actorId: string,
  actorName: string
): SettlementEntity {
  const trip = store.trips.find((t) => t.id === input.tripId);
  if (!trip) {
    throw new AppError(404, 'TRIP_NOT_FOUND', `Trip ${input.tripId} not found`);
  }
  if (trip.status === 'Rejected' || trip.isFlagged) {
    throw new AppError(409, 'TRIP_FLAGGED', 'Cannot settle a flagged or rejected trip');
  }

  // Idempotent return if already settled
  const existing = store.settlements.find((s) => s.tripId === trip.id);
  if (existing) {
    return existing;
  }

  const grossAmount = (trip.appBookings + trip.walkInBookings) * trip.fareEtb;
  const commissionAmount = Math.round(grossAmount * COMMISSION_RATE);
  const netAmount = Math.max(0, grossAmount - commissionAmount - GATE_LEVY_ETB);
  const voucherNo = `STL-2026-${String(store.settlementSeq++).padStart(4, '0')}`;
  const settledAt = new Date().toISOString();

  const settlement: SettlementEntity = {
    id: randomUUID(),
    voucherNo,
    tripId: trip.id,
    driverId: trip.driverId,
    operatorId: actorId,
    grossAmount,
    commissionAmount,
    gateLevyAmount: GATE_LEVY_ETB,
    netAmount,
    method: input.method,
    settledAt,
  };

  store.settlements.push(settlement);

  const oldStatus = trip.settlementStatus;
  trip.settlementStatus = 'Settled';
  trip.settlementVoucher = voucherNo;
  trip.settledAt = settledAt;
  trip.settledBy = actorName;

  appendAuditLog({
    entityType: 'DriverSettlement',
    entityId: settlement.id,
    action: 'SETTLEMENT_COMPLETED',
    oldValue: { settlementStatus: oldStatus },
    newValue: {
      voucherNo,
      tripId: trip.id,
      grossAmount,
      commissionAmount,
      gateLevyAmount: GATE_LEVY_ETB,
      netAmount,
      method: input.method,
    },
    actorId,
    actorRole: 'STATION_OPERATOR',
    channel: 'StationOperatorWeb',
  });

  return settlement;
}
