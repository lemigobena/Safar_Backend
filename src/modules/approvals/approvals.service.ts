import { randomUUID } from 'node:crypto';
import { appendAuditLog, store, type ApprovalEntity } from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type { CreateApprovalInput } from './approvals.schema.js';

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
  } else {
    trip.status = 'Rejected';
    trip.isFlagged = true;
    trip.holdCode = code;
    trip.rejectionReason = approval.reason ?? 'Departure rejected';
    delete trip.approvalCode;
  }

  appendAuditLog({
    entityType: 'Approval',
    entityId: approval.id,
    action: approved ? 'TRIP_APPROVED' : 'TRIP_REJECTED',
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
