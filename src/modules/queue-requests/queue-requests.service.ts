import {
  formatDriverTripAnnouncedSms,
  formatQueueRequestRejectedSms,
} from '../../adapters/sms.js';
import { sendSmsOrRetry } from '../../adapters/smsRetry.js';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import type { Models } from '../../generated/prisma/contract.d.js';
import type { AuthenticatedUser } from '../../middlewares/auth.middleware.js';
import { publishToDriver } from '../../realtime/liveEvents.js';
import {
  formatEthiopianDateTime,
  getEthiopianDate,
  getEthiopianDayBounds,
} from '../../utils/ethiopianTime.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { calculateTripDurationMs } from '../../utils/tripDuration.js';
import { type DbExecutor, logAudit } from '../audit/audit.service.js';
import {
  assertSingleTripFits,
  createSingleTrip,
  lockDriver,
  planSingleTrip,
  toAnnouncedTripView,
  type TripTimeInterval,
} from '../trips/trips.service.js';
import type {
  CreateQueueRequestInput,
  DecideQueueRequestInput,
  QueueRequestListQuery,
} from './queue-requests.schema.js';

type StoredStatus = Models.public_QueueRequest['status'];
export type QueueRequestStatus = StoredStatus | 'Expired';

const MAX_LISTED = 100;

export interface QueueRequestView {
  id: string;
  status: QueueRequestStatus;
  routeId: string;
  origin: string;
  originStationName: string;
  destination: string;
  destinationStationName: string;
  officialFareEtb: number;
  vehicleId: string;
  plateNo: string;
  seatCapacity: number;
  plannedDeparture: string;
  /** Seats people were waiting for when the driver asked. */
  waitingSeats: number;
  rejectionReason: string | null;
  decidedAt: string | null;
  tripId: string | null;
  createdAt: string;
}

export interface StationQueueRequestView extends QueueRequestView {
  driver: { id: string; name: string; phone: string; licenseNo: string; licenseExpiry: string };
  /** Seats people are waiting for now on this route and day. */
  waitingSeatsNow: number;
  /** Seats of the vehicles already approved for this queue. */
  approvedSeats: number;
}

/** Nobody answered before departure: nothing needs to run to expire a request. */
function currentStatus(status: StoredStatus, plannedDeparture: Date, now: Date): QueueRequestStatus {
  return status === 'Pending' && plannedDeparture.getTime() <= now.getTime() ? 'Expired' : status;
}

function loadRequests() {
  return db.orm.public.QueueRequest.include('route', (r) =>
    r.include('originStation').include('destinationStation'),
  )
    .include('vehicle')
    .include('driver');
}

type LoadedRequest = Awaited<ReturnType<ReturnType<typeof loadRequests>['all']>>[number];

function toView(row: LoadedRequest, now: Date): QueueRequestView {
  const { route, vehicle } = row;
  if (!route?.originStation || !route.destinationStation || !vehicle) {
    throw new Error(`Queue request ${row.id} has no route or vehicle`);
  }
  return {
    id: row.id,
    status: currentStatus(row.status, row.plannedDeparture, now),
    routeId: row.routeId,
    origin: route.originStation.city,
    originStationName: route.originStation.name,
    destination: route.destinationStation.city,
    destinationStationName: route.destinationStation.name,
    officialFareEtb: decimalToNumber(route.officialFare),
    vehicleId: row.vehicleId,
    plateNo: vehicle.plateNo,
    seatCapacity: vehicle.seatCapacity,
    plannedDeparture: row.plannedDeparture.toISOString(),
    waitingSeats: row.waitingSeats,
    rejectionReason: row.rejectionReason,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    tripId: row.tripId,
    createdAt: row.createdAt.toISOString(),
  };
}

async function getView(id: string, now: Date): Promise<QueueRequestView> {
  const row = await loadRequests().where({ id }).first();
  if (!row) {
    throw requestNotFound();
  }
  return toView(row, now);
}

function requestNotFound() {
  return Errors.notFound('QUEUE_REQUEST_NOT_FOUND', 'Queue request not found');
}

async function countWaitingSeats(routeId: string, departure: Date): Promise<number> {
  const { start, end } = getEthiopianDayBounds(getEthiopianDate(departure));
  const waiting = await db.orm.public.TripRequest.where({ routeId })
    .where((r) => r.requestedDate.gte(start))
    .where((r) => r.requestedDate.lt(end))
    .all();
  return waiting.reduce((sum, r) => sum + r.seatsRequested, 0);
}

async function assertNoPendingOverlap(
  tx: DbExecutor,
  driverId: string,
  interval: TripTimeInterval,
  now: Date,
): Promise<void> {
  const pending = await tx.orm.public.QueueRequest.where({ driverId, status: 'Pending' })
    .where((q) => q.plannedDeparture.gt(now))
    .include('route')
    .all();
  for (const other of pending) {
    const startMs = other.plannedDeparture.getTime();
    const endMs =
      startMs +
      calculateTripDurationMs(
        other.route?.distanceKm,
        env.TRIP_AVERAGE_SPEED_KMH,
        env.TRIP_DEFAULT_DURATION_MINUTES,
      );
    if (interval.startMs < endMs && startMs < interval.endMs) {
      throw Errors.conflict(
        'QUEUE_REQUEST_OVERLAP',
        `You already asked for a queue at that time (${formatEthiopianDateTime(other.plannedDeparture)})`,
        { conflictingRequestId: other.id },
      );
    }
  }
}

export async function createQueueRequest(
  driverId: string,
  input: CreateQueueRequestInput,
): Promise<QueueRequestView> {
  const now = new Date();
  const plan = await planSingleTrip(driverId, input, now);
  const waitingSeats = await countWaitingSeats(plan.route.id, plan.depDate);
  if (waitingSeats === 0) {
    throw Errors.conflict(
      'QUEUE_EMPTY',
      'Nobody is waiting on this route that day. Announce a normal trip instead.',
    );
  }

  const created = await db.transaction(async (tx) => {
    await lockDriver(tx, driverId, now);
    await assertSingleTripFits(tx, plan);
    await assertNoPendingOverlap(tx, driverId, plan.interval, now);

    const row = await tx.orm.public.QueueRequest.create({
      driverId,
      vehicleId: plan.vehicle.id,
      routeId: plan.route.id,
      stationId: plan.route.originStationId,
      plannedDeparture: plan.depDate,
      waitingSeats,
      channel: input.channel,
      status: 'Pending',
      updatedAt: now,
    });
    await logAudit(
      {
        entityType: 'QueueRequest',
        entityId: row.id,
        action: 'QUEUE_REQUESTED',
        newValue: {
          routeId: row.routeId,
          stationId: row.stationId,
          vehicleId: row.vehicleId,
          plannedDeparture: row.plannedDeparture.toISOString(),
          waitingSeats,
          status: 'Pending',
        },
        actorId: driverId,
        actorRole: 'DRIVER',
        channel: input.channel,
      },
      tx,
    );
    return row;
  });

  publishToDriver(driverId, { type: 'queue-request', requestId: created.id });
  return getView(created.id, now);
}

export async function listDriverQueueRequests(
  driverId: string,
  query: QueueRequestListQuery = {},
): Promise<QueueRequestView[]> {
  const now = new Date();
  const rows = await loadRequests()
    .where({ driverId })
    .orderBy([(q) => q.createdAt.desc(), (q) => q.id.asc()])
    .limit(MAX_LISTED)
    .all();
  const views = rows.map((row) => toView(row, now));
  return query.status ? views.filter((v) => v.status === query.status) : views;
}

/** Re-reads the request under the driver lock and refuses it unless it still waits for an answer. */
async function lockPendingRequest(tx: DbExecutor, id: string, driverId: string, now: Date) {
  await lockDriver(tx, driverId, now);
  const row = await tx.orm.public.QueueRequest.where({ id }).first();
  if (!row) {
    throw requestNotFound();
  }
  const status = currentStatus(row.status, row.plannedDeparture, now);
  if (status === 'Expired') {
    throw Errors.conflict('QUEUE_REQUEST_EXPIRED', 'The departure time of this request has passed');
  }
  if (status !== 'Pending') {
    throw Errors.conflict('QUEUE_REQUEST_CLOSED', `This request is already ${status.toLowerCase()}`, {
      status,
    });
  }
  return row;
}

export async function cancelQueueRequest(
  driverId: string,
  id: string,
  channel: 'Mobile' | 'USSD',
): Promise<QueueRequestView> {
  const now = new Date();
  const own = await db.orm.public.QueueRequest.where({ id, driverId }).first();
  if (!own) {
    throw requestNotFound();
  }

  await db.transaction(async (tx) => {
    await lockPendingRequest(tx, id, driverId, now);
    await tx.orm.public.QueueRequest.where({ id }).update({ status: 'Cancelled', updatedAt: now });
    await logAudit(
      {
        entityType: 'QueueRequest',
        entityId: id,
        action: 'QUEUE_REQUEST_CANCELLED',
        oldValue: { status: 'Pending' },
        newValue: { status: 'Cancelled' },
        actorId: driverId,
        actorRole: 'DRIVER',
        channel,
      },
      tx,
    );
  });

  publishToDriver(driverId, { type: 'queue-request', requestId: id });
  return getView(id, now);
}

/**
 * The operator's database account. Station sign-in still issues ids from the in-memory
 * store, so an unknown id falls back to the email of the same signed token.
 */
async function resolveOperator(user: AuthenticatedUser) {
  const byId = await db.orm.public.StationOperator.where({ id: user.id }).first();
  const operator =
    byId ??
    (user.email
      ? await db.orm.public.StationOperator.where({ email: user.email }).first()
      : null);
  if (!operator || !operator.isActive) {
    throw Errors.forbidden(
      'OPERATOR_NOT_REGISTERED',
      'No active Station Operator account was found for this sign-in',
    );
  }
  return operator;
}

export async function listStationQueueRequests(
  user: AuthenticatedUser,
  query: QueueRequestListQuery = {},
): Promise<StationQueueRequestView[]> {
  const now = new Date();
  const operator = await resolveOperator(user);
  const rows = await loadRequests()
    .where({ stationId: operator.assignedStationId })
    .orderBy([(q) => q.createdAt.desc(), (q) => q.id.asc()])
    .limit(MAX_LISTED)
    .all();

  const queues = new Map<string, Promise<{ waitingSeatsNow: number; approvedSeats: number }>>();
  const loadQueue = (routeId: string, departure: Date) => {
    const day = getEthiopianDate(departure);
    const key = `${routeId}:${day}`;
    let queue = queues.get(key);
    if (!queue) {
      queue = Promise.all([
        countWaitingSeats(routeId, departure),
        countApprovedSeats(routeId, day),
      ]).then(([waitingSeatsNow, approvedSeats]) => ({ waitingSeatsNow, approvedSeats }));
      queues.set(key, queue);
    }
    return queue;
  };

  const views: StationQueueRequestView[] = [];
  for (const row of rows) {
    const view = toView(row, now);
    if ((query.status && view.status !== query.status) || !row.driver) continue;
    views.push({
      ...view,
      driver: {
        id: row.driver.id,
        name: row.driver.name,
        phone: row.driver.phone,
        licenseNo: row.driver.licenseNo,
        licenseExpiry: row.driver.licenseExpiry.toISOString(),
      },
      ...(await loadQueue(row.routeId, row.plannedDeparture)),
    });
  }
  return views;
}

async function countApprovedSeats(routeId: string, day: string): Promise<number> {
  const { start, end } = getEthiopianDayBounds(day);
  const approved = await db.orm.public.QueueRequest.where({ routeId, status: 'Approved' })
    .where((q) => q.plannedDeparture.gte(start))
    .where((q) => q.plannedDeparture.lt(end))
    .include('vehicle')
    .include('trip')
    .all();
  return approved
    .filter((q) => q.trip && q.trip.status !== 'Cancelled' && q.trip.status !== 'Rejected')
    .reduce((sum, q) => sum + (q.vehicle?.seatCapacity ?? 0), 0);
}

export async function decideQueueRequest(
  user: AuthenticatedUser,
  id: string,
  input: DecideQueueRequestInput,
) {
  const now = new Date();
  const operator = await resolveOperator(user);
  const request = await loadRequests().where({ id }).first();
  if (!request || !request.driver) {
    throw requestNotFound();
  }
  if (request.stationId !== operator.assignedStationId) {
    throw Errors.forbidden(
      'STATION_SCOPE_VIOLATION',
      'This request belongs to another departure station',
    );
  }
  const { driver } = request;
  const requestChannel = request.channel === 'USSD' ? 'USSD' : 'Mobile';
  const approve = input.decision === 'Approved';
  const isOpen = currentStatus(request.status, request.plannedDeparture, now) === 'Pending';

  // Licence, permit and route may have changed since the driver asked.
  const plan =
    approve && isOpen
      ? await planSingleTrip(
          driver.id,
          {
            routeId: request.routeId,
            vehicleId: request.vehicleId,
            plannedDeparture: request.plannedDeparture.toISOString(),
            channel: requestChannel,
          },
          now,
        )
      : null;

  const trip = await db.transaction(async (tx) => {
    await lockPendingRequest(tx, id, driver.id, now);
    const created = plan ? await createSingleTrip(tx, plan) : null;
    const reason = input.decision === 'Rejected' ? input.reason : null;
    await tx.orm.public.QueueRequest.where({ id }).update({
      status: input.decision,
      decidedByOperatorId: operator.id,
      decidedAt: now,
      rejectionReason: reason,
      tripId: created?.id ?? null,
      updatedAt: now,
    });
    await logAudit(
      {
        entityType: 'QueueRequest',
        entityId: id,
        action: approve ? 'QUEUE_REQUEST_APPROVED' : 'QUEUE_REQUEST_REJECTED',
        oldValue: { status: 'Pending' },
        newValue: { status: input.decision, reason, tripId: created?.id ?? null },
        actorId: operator.id,
        actorRole: 'STATION_OPERATOR',
        channel: 'Web',
      },
      tx,
    );
    return created;
  });
  publishToDriver(driver.id, { type: 'queue-request', requestId: id });

  const view = await getView(id, now);
  const message =
    input.decision === 'Approved'
      ? formatDriverTripAnnouncedSms({
          lang: driver.preferredLang,
          origin: view.origin,
          destination: view.destination,
          plateNo: view.plateNo,
          plannedDeparture: view.plannedDeparture,
          fareEtb: view.officialFareEtb,
        })
      : formatQueueRequestRejectedSms({
          lang: driver.preferredLang,
          origin: view.origin,
          destination: view.destination,
          plannedDeparture: view.plannedDeparture,
          reason: input.reason,
        });
  await sendSmsOrRetry(
    {
      to: driver.phone,
      message,
      lang: driver.preferredLang,
      metadata: { queueRequestId: id, tripId: view.tripId },
    },
    `queue-decision:${id}`,
  );

  return { request: view, trip: plan && trip ? toAnnouncedTripView(plan, trip) : null };
}
