import { db } from '../../config/db.js';
import { publishTripChanged } from '../../realtime/liveEvents.js';
import { AppError, Errors } from '../../utils/response.js';
import { nextCode, retryOnDuplicate, yearPrefix } from '../../utils/sequence.js';
import { logAudit } from '../audit/audit.service.js';
import {
  assertOwnTrip,
  flagReason,
  latestFlag,
  loadStationTrips,
  lockOwnTrip,
  routeLabel,
  timeLabel,
} from '../station-operators/stationTrip.js';
import type { CorrectFlagInput, CreateApprovalInput, FlaggedListQuery } from './approvals.schema.js';

const DECIDABLE_STATUSES = ['Announced', 'Boarding', 'Delayed'];

export interface StationActor {
  id: string;
  name: string;
  stationId?: string | undefined;
}

export interface ApprovalView {
  id: string;
  tripId: string;
  operatorId: string;
  approvalCode: string;
  capabilityPassed: boolean;
  decision: 'Approved' | 'Rejected';
  reason?: string;
  decidedAt: string;
}

function toApprovalView(row: {
  id: string;
  tripId: string;
  operatorId: string;
  approvalCode: string;
  capabilityPassed: boolean;
  decision: 'Approved' | 'Rejected';
  reason: string | null;
  decidedAt: Date;
}): ApprovalView {
  return {
    id: row.id,
    tripId: row.tripId,
    operatorId: row.operatorId,
    approvalCode: row.approvalCode,
    capabilityPassed: row.capabilityPassed,
    decision: row.decision,
    ...(row.reason ? { reason: row.reason } : {}),
    decidedAt: row.decidedAt.toISOString(),
  };
}

/** A trip is decided once; asking again returns the first decision. */
export async function decideApproval(input: CreateApprovalInput, operator: StationActor): Promise<ApprovalView> {
  const approval = await retryOnDuplicate(() =>
    db.transaction(async (tx) => {
      const now = new Date();
      const trip = await lockOwnTrip(tx, input.tripId, operator.stationId);
      if (trip.approval) return trip.approval;
      if (!DECIDABLE_STATUSES.includes(trip.status)) {
        throw Errors.conflict('TRIP_NOT_DECIDABLE', `Trip ${trip.id} is ${trip.status} and can no longer be decided`);
      }

      const approved = input.capabilityPassed && trip.driver.licenseExpiry.getTime() > now.getTime();
      const reason = approved ? null : (input.reason ?? 'Failed manual capability check or expired license');
      const codes = await tx.orm.public.Approval.select('approvalCode').all();
      const created = await tx.orm.public.Approval.create({
        tripId: trip.id,
        operatorId: operator.id,
        approvalCode: nextCode(
          approved ? yearPrefix('APR', now) : 'HOLD-',
          codes.map((c) => c.approvalCode),
        ),
        capabilityPassed: approved,
        decision: approved ? 'Approved' : 'Rejected',
        reason,
        decidedAt: now,
      });

      const status = approved ? 'Approved' : 'Rejected';
      await tx.orm.public.Trip.where({ id: trip.id }).update({ status, isFlagged: !approved, updatedAt: now });
      if (approved) {
        await tx.orm.public.TripFlag.where({ tripId: trip.id, status: 'open' }).updateAll({
          status: 'resolved',
          reviewNote: 'Approved by the Station Operator',
          reviewedById: operator.id,
          reviewedByRole: 'STATION_OPERATOR',
          reviewedAt: now,
          updatedAt: now,
        });
      } else {
        await tx.orm.public.TripFlag.create({ tripId: trip.id, flagType: 'Other', status: 'open', updatedAt: now });
      }
      await logAudit(
        {
          entityType: 'Approval',
          entityId: created.id,
          action: approved ? 'TRIP_APPROVED' : 'TRIP_REJECTED',
          oldValue: { status: trip.status },
          newValue: {
            stationId: trip.stationId,
            tripId: trip.id,
            status,
            approvalCode: created.approvalCode,
            decision: created.decision,
            reason,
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
  publishTripChanged(approval.tripId);
  return toApprovalView(approval);
}

export async function getApprovalByTripId(tripId: string, stationId: string | undefined): Promise<ApprovalView> {
  const approval = await db.orm.public.Approval.where({ tripId }).include('trip').first();
  if (!approval) {
    throw new AppError(404, 'APPROVAL_NOT_FOUND', `No approval record for trip ${tripId}`);
  }
  assertOwnTrip(stationId, approval.trip);
  return toApprovalView(approval);
}

/** Every trip of the station that was flagged, newest first, including the reviewed ones. */
export async function loadFlaggedTrips(stationId: string) {
  const flagRows = await db.orm.public.TripFlag.include('trip').all();
  const withFlag = flagRows.filter((f) => f.trip?.stationId === stationId).map((f) => f.tripId);
  const marked = await db.orm.public.Trip.where({ stationId, isFlagged: true }).select('id').all();
  const ids = [...new Set([...withFlag, ...marked.map((t) => t.id)])];
  if (ids.length === 0) return [];
  return loadStationTrips()
    .where((t) => t.id.in(ids))
    .orderBy((t) => t.plannedDeparture.desc())
    .all();
}

export async function listFlaggedDepartures(stationId: string, query: FlaggedListQuery) {
  const now = new Date();
  const [trips, managers, operators] = await Promise.all([
    loadFlaggedTrips(stationId),
    db.orm.public.StationManager.where({ stationId }).all(),
    db.orm.public.StationOperator.where({ assignedStationId: stationId }).all(),
  ]);
  const nameOf = new Map([...managers, ...operators].map((p) => [p.id, p.name]));

  const items = trips
    .map((trip) => {
      const flag = latestFlag(trip.flags);
      const resolutionStatus = flag?.status ?? 'open';
      const reason = flagReason(trip);
      const note = flag?.correctionNote ?? flag?.reviewNote;
      return {
        id: trip.id,
        tripId: trip.id,
        route: routeLabel(trip.route!),
        driverName: trip.driver.name,
        plateNo: trip.vehicle.plateNo,
        departedAt: timeLabel(trip.actualDeparture ?? trip.plannedDeparture, now),
        stationId: trip.stationId,
        resolved: resolutionStatus !== 'open',
        resolutionStatus,
        ...(reason ? { flagReason: reason } : {}),
        ...(flag?.reviewedAt
          ? {
              reasonCode: flag.reasonCode ?? 'other',
              correctionNote: note ?? '',
              reviewedBy: nameOf.get(flag.reviewedById ?? '') ?? '',
              reviewedAt: flag.reviewedAt.toISOString(),
            }
          : {}),
      };
    })
    .filter((item) => !query.status || query.status === 'all' || item.resolutionStatus === query.status);

  return { items, total: items.length };
}

export async function correctFlaggedDeparture(tripId: string, input: CorrectFlagInput, manager: StationActor) {
  return db.transaction(async (tx) => {
    const now = new Date();
    const trip = await lockOwnTrip(tx, tripId, manager.stationId);
    const flag = latestFlag(trip.flags);
    if (flag && flag.status !== 'open') {
      throw Errors.conflict('FLAG_ALREADY_CORRECTED', `Flagged departure ${tripId} has already been ${flag.status}`);
    }
    if (!flag && !trip.isFlagged) {
      throw Errors.badRequest('TRIP_NOT_FLAGGED', `Trip ${tripId} is not flagged for correction`);
    }

    const review = {
      status: input.outcome,
      reasonCode: input.reasonCode,
      correctionNote: input.note,
      reviewedById: manager.id,
      reviewedByRole: 'STATION_MANAGER',
      reviewedAt: now,
      updatedAt: now,
    };
    let flagId = flag?.id;
    if (flagId) {
      await tx.orm.public.TripFlag.where({ id: flagId }).update(review);
    } else {
      flagId = (await tx.orm.public.TripFlag.create({ tripId, flagType: 'Other', ...review })).id;
    }
    // An escalated trip stays marked, so the Regional Manager still sees it.
    if (input.outcome === 'resolved') {
      await tx.orm.public.Trip.where({ id: tripId }).update({ isFlagged: false, updatedAt: now });
    }
    await logAudit(
      {
        entityType: 'FlagCorrection',
        entityId: flagId,
        action: input.outcome === 'escalated' ? 'FLAG_ESCALATED' : 'FLAG_RESOLVED',
        oldValue: { flagResolution: 'open' },
        newValue: {
          stationId: trip.stationId,
          tripId,
          outcome: input.outcome,
          reasonCode: input.reasonCode,
          note: input.note,
        },
        actorId: manager.id,
        actorRole: 'STATION_MANAGER',
        channel: 'StationManagerWeb',
      },
      tx,
    );

    return {
      id: flagId,
      tripId,
      stationId: trip.stationId,
      outcome: input.outcome,
      reasonCode: input.reasonCode,
      note: input.note,
      reviewedBy: manager.id,
      reviewedByName: manager.name,
      reviewedAt: now.toISOString(),
    };
  });
}
