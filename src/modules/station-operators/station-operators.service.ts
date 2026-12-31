import { db } from '../../config/db.js';
import { publishTripChanged } from '../../realtime/liveEvents.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { nextCode, retryOnDuplicate, yearPrefix } from '../../utils/sequence.js';
import type { StationActor } from '../approvals/approvals.service.js';
import { logAudit } from '../audit/audit.service.js';
import type { CreateSettlementInput } from './station-operators.schema.js';
import { loadTripsOfDay, lockOwnTrip, toStationTrip } from './stationTrip.js';

const GATE_LEVY_ETB = 150;
const COMMISSION_RATE = 0.05;

export async function getOperatorDashboard(stationId: string | undefined) {
  const station = stationId ? await db.orm.public.Station.where({ id: stationId }).first() : null;
  if (!station) throw Errors.forbidden('STATION_SCOPE_REQUIRED', 'Authenticated user is not assigned to a station');

  const now = new Date();
  const queue = (await loadTripsOfDay(station.id, now)).map((trip) => toStationTrip(trip, now));
  return {
    stationId: station.id,
    stationName: station.name,
    shift: '06:00 - 18:00 EAT',
    kpis: {
      departuresToday: queue.length,
      pendingApprovals: queue.filter((t) => t.status === 'Announced').length,
      approvedCount: queue.filter((t) => t.status === 'Approved' || t.status === 'Boarding').length,
      flaggedCount: queue.filter((t) => t.isFlagged || t.status === 'Rejected').length,
      todayRevenueEtb: queue
        .filter((t) => t.settlementStatus === 'Settled')
        .reduce((sum, t) => sum + t.bookedSeats * t.fareEtb, 0),
      totalBookedSeats: queue.reduce((sum, t) => sum + t.bookedSeats, 0),
    },
    queue,
  };
}

function toSettlementView(row: {
  id: string;
  voucherNo: string | null;
  tripId: string;
  driverId: string;
  operatorId: string;
  amount: string | number | { toString(): string };
  grossAmount: string | number | { toString(): string } | null;
  commissionAmount: string | number | { toString(): string } | null;
  gateLevyAmount: string | number | { toString(): string } | null;
  method: string | null;
  settledAt: Date;
}) {
  return {
    id: row.id,
    voucherNo: row.voucherNo ?? '',
    tripId: row.tripId,
    driverId: row.driverId,
    operatorId: row.operatorId,
    grossAmount: decimalToNumber(row.grossAmount ?? row.amount),
    commissionAmount: decimalToNumber(row.commissionAmount ?? 0),
    gateLevyAmount: decimalToNumber(row.gateLevyAmount ?? 0),
    netAmount: decimalToNumber(row.amount),
    method: row.method ?? '',
    settledAt: row.settledAt.toISOString(),
  };
}

export async function listSettlements(stationId: string | undefined) {
  if (!stationId) return [];
  const rows = await db.orm.public.DriverSettlement.where((s) => s.trip.some((t) => t.stationId.eq(stationId)))
    .orderBy((s) => s.settledAt.desc())
    .all();
  return rows.map(toSettlementView);
}

/** Pays the driver once per trip; asking again returns the first payment. */
export async function createDailySettlement(input: CreateSettlementInput, operator: StationActor) {
  const settlement = await retryOnDuplicate(() =>
    db.transaction(async (tx) => {
      const now = new Date();
      const trip = await lockOwnTrip(tx, input.tripId, operator.stationId);
      if (trip.status === 'Rejected' || trip.isFlagged) {
        throw Errors.conflict('TRIP_FLAGGED', 'Cannot settle a flagged or rejected trip');
      }
      if (trip.settlements[0]) return trip.settlements[0];
      if (trip.status === 'Cancelled') {
        throw Errors.conflict('TRIP_CANCELLED', 'Cannot settle a cancelled trip');
      }

      const grossAmount = trip.reservations
        .filter((r) => r.status === 'Confirmed' && r.payment?.status === 'Paid')
        .reduce((sum, r) => sum + decimalToNumber(r.payment!.amount), 0);
      const commissionAmount = Math.round(grossAmount * COMMISSION_RATE);
      const netAmount = Math.max(0, grossAmount - commissionAmount - GATE_LEVY_ETB);
      const used = await tx.orm.public.DriverSettlement.select('voucherNo').all();
      const created = await tx.orm.public.DriverSettlement.create({
        tripId: trip.id,
        driverId: trip.driverId,
        operatorId: operator.id,
        voucherNo: nextCode(
          yearPrefix('STL', now),
          used.map((s) => s.voucherNo),
        ),
        grossAmount: grossAmount.toFixed(2),
        commissionAmount: commissionAmount.toFixed(2),
        gateLevyAmount: GATE_LEVY_ETB.toFixed(2),
        amount: netAmount.toFixed(2),
        method: input.method,
        settledAt: now,
      });
      await logAudit(
        {
          entityType: 'DriverSettlement',
          entityId: created.id,
          action: 'SETTLEMENT_COMPLETED',
          oldValue: { settlementStatus: 'Pending' },
          newValue: {
            stationId: trip.stationId,
            voucherNo: created.voucherNo,
            tripId: trip.id,
            grossAmount,
            commissionAmount,
            gateLevyAmount: GATE_LEVY_ETB,
            netAmount,
            method: input.method,
          },
          actorId: operator.id,
          actorRole: 'STATION_OPERATOR',
          channel: 'StationOperatorWeb',
        },
        tx,
      );
      return created;
    }),
  );
  publishTripChanged(settlement.tripId);
  return toSettlementView(settlement);
}
