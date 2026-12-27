import { randomUUID } from 'node:crypto';
import { assertSameStation } from '../../middlewares/stationScope.middleware.js';
import {
  appendAuditLog,
  store,
  type ApprovalEntity,
  type FlagCorrectionEntity,
} from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type {
  CorrectFlagInput,
  CreateApprovalInput,
  FlaggedListQuery,
} from './approvals.schema.js';

export function decideApproval(input: CreateApprovalInput, operatorId: string): ApprovalEntity {
  const trip = store.trips.find((t) => t.id === input.tripId);
  if (!trip) {
    throw new AppError(404, 'TRIP_NOT_FOUND', `Trip ${input.tripId} not found`);
  }

  // Idempotent return if same decision already exists
  const existing = store.approvals.find((a) => a.tripId === trip.id);
  if (existing) {
    return existing;
  }

  const oldStatus = trip.status;
  const approved = input.capabilityPassed && trip.licenseValid;
  const code = approved
    ? `APR-2026-${String(store.approvalSeq++).padStart(4, '0')}`
    : `HOLD-${String(store.approvalSeq++).padStart(4, '0')}`;

  const approval: ApprovalEntity = {
    id: randomUUID(),
    tripId: trip.id,
    operatorId,
    approvalCode: code,
    capabilityPassed: approved,
    decision: approved ? 'Approved' : 'Rejected',
    ...(approved ? {} : { reason: input.reason ?? 'Failed manual capability check or expired license' }),
    decidedAt: new Date().toISOString(),
  };

  store.approvals.push(approval);

  if (approved) {
    trip.status = 'Approved';
    trip.isFlagged = false;
    trip.approvalCode = code;
    delete trip.holdCode;
    delete trip.rejectionReason;
    delete trip.flagResolution;
  } else {
    trip.status = 'Rejected';
    trip.isFlagged = true;
    trip.flagResolution = 'open';
    trip.holdCode = code;
    trip.rejectionReason = approval.reason ?? 'Departure rejected';
    delete trip.approvalCode;
  }

  appendAuditLog({
    entityType: 'Approval',
    entityId: approval.id,
    action: approved ? 'TRIP_APPROVED' : 'TRIP_REJECTED',
    stationId: trip.stationId,
    oldValue: { status: oldStatus },
    newValue: {
      status: trip.status,
      approvalCode: code,
      decision: approval.decision,
      reason: approval.reason ?? null,
    },
    actorId: operatorId,
    actorRole: 'STATION_OPERATOR',
    channel: 'StationOperatorWeb',
  });

  return approval;
}

export function getApprovalByTripId(tripId: string): ApprovalEntity {
  const approval = store.approvals.find((a) => a.tripId === tripId);
  if (!approval) {
    throw new AppError(404, 'APPROVAL_NOT_FOUND', `No approval record for trip ${tripId}`);
  }
  return approval;
}

export function listFlaggedDepartures(stationId: string, query: FlaggedListQuery) {
  const statusFilter = query.status ?? 'all';
  const correctionsByTrip = new Map(store.flagCorrections.map((c) => [c.tripId, c]));

  const items = store.trips
    .filter((trip) => trip.stationId === stationId && trip.isFlagged)
    .map((trip) => {
      const correction = correctionsByTrip.get(trip.id);
      const resolutionStatus = trip.flagResolution ?? (correction ? correction.outcome : 'open');
      return {
        id: trip.id,
        tripId: trip.id,
        route: trip.route,
        driverName: trip.driverName,
        plateNo: trip.plateNo,
        departedAt: trip.plannedDeparture,
        stationId: trip.stationId,
        resolved: resolutionStatus !== 'open',
        resolutionStatus,
        ...(trip.rejectionReason ? { flagReason: trip.rejectionReason } : {}),
        ...(correction
          ? {
              reasonCode: correction.reasonCode,
              correctionNote: correction.note,
              reviewedBy: correction.reviewedByName,
              reviewedAt: correction.reviewedAt,
            }
          : {}),
      };
    })
    .filter((item) => statusFilter === 'all' || item.resolutionStatus === statusFilter);

  return { items, total: items.length };
}

export function correctFlaggedDeparture(
  tripId: string,
  input: CorrectFlagInput,
  stationId: string,
  actorId: string,
  actorName: string
): FlagCorrectionEntity {
  const trip = store.trips.find((t) => t.id === tripId);
  if (!trip) {
    throw new AppError(404, 'TRIP_NOT_FOUND', `Trip ${tripId} not found`);
  }

  assertSameStation(stationId, trip.stationId, 'flagged departure');

  if (!trip.isFlagged) {
    throw new AppError(400, 'TRIP_NOT_FLAGGED', `Trip ${tripId} is not flagged for correction`);
  }

  const existing = store.flagCorrections.find((c) => c.tripId === trip.id);
  if (existing || (trip.flagResolution && trip.flagResolution !== 'open')) {
    throw new AppError(
      409,
      'FLAG_ALREADY_CORRECTED',
      `Flagged departure ${tripId} has already been ${trip.flagResolution ?? existing?.outcome}`
    );
  }

  const correction: FlagCorrectionEntity = {
    id: randomUUID(),
    tripId: trip.id,
    stationId: trip.stationId,
    outcome: input.outcome,
    reasonCode: input.reasonCode,
    note: input.note,
    reviewedBy: actorId,
    reviewedByName: actorName,
    reviewedAt: new Date().toISOString(),
  };

  store.flagCorrections.push(correction);
  trip.flagResolution = input.outcome;
  trip.correctionId = correction.id;

  appendAuditLog({
    entityType: 'FlagCorrection',
    entityId: correction.id,
    action: input.outcome === 'escalated' ? 'FLAG_ESCALATED' : 'FLAG_RESOLVED',
    stationId: trip.stationId,
    oldValue: { flagResolution: 'open' },
    newValue: {
      tripId: trip.id,
      outcome: input.outcome,
      reasonCode: input.reasonCode,
      note: input.note,
    },
    actorId,
    actorRole: 'STATION_MANAGER',
    channel: 'StationManagerWeb',
  });

  return correction;
}
