import { sendSms } from '../../adapters/sms.js';
import { db } from '../../config/db.js';
import {
  formatEthiopianDateTime,
  getEthiopianDate,
  getEthiopianDayBounds,
  getEthiopianWindowSlot,
} from '../../utils/ethiopianTime.js';
import type { LanguageCode } from '../../utils/jwt.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';

export interface DemandCandidate {
  id: string;
  passengerId: string;
  requestedDate: Date;
  seatsRequested: number;
  createdAt: Date;
}

export interface OrderedDemandAllocation<T extends DemandCandidate> {
  priority: Array<{ request: T; fifoPosition: number; windowMatched: boolean }>;
  waitlist: Array<{ request: T; fifoPosition: number; windowMatched: boolean }>;
  seatsAllocated: number;
  remainingSeats: number;
}

/**
 * Pure FIFO allocator for matching waiting `TripRequest`s to an approved trip:
 * 1. Requests in the exact same 2-hour EAT window are prioritized before other
 *    windows on the same Ethiopian day.
 * 2. Within each tier, requests are ordered strictly FIFO (`createdAt ASC`, `id ASC`).
 * 3. Requests fitting within `availableSeats` enter the `priority` batch; the rest
 *    remain in `waitlist` with their exact queue position preserved.
 */
export function orderAndBatchDemandRequests<T extends DemandCandidate>(
  requests: readonly T[],
  tripDeparture: Date,
  availableSeats: number,
): OrderedDemandAllocation<T> {
  const tripWindowKey = getEthiopianWindowSlot(tripDeparture).key;

  const sorted = [...requests].sort((a, b) => {
    const aMatched = getEthiopianWindowSlot(a.requestedDate).key === tripWindowKey ? 0 : 1;
    const bMatched = getEthiopianWindowSlot(b.requestedDate).key === tripWindowKey ? 0 : 1;
    if (aMatched !== bMatched) return aMatched - bMatched;

    const timeDiff = a.createdAt.getTime() - b.createdAt.getTime();
    if (timeDiff !== 0) return timeDiff;

    return a.id.localeCompare(b.id);
  });

  const priority: Array<{ request: T; fifoPosition: number; windowMatched: boolean }> = [];
  const waitlist: Array<{ request: T; fifoPosition: number; windowMatched: boolean }> = [];
  let seatsAllocated = 0;
  const maxSeats = Math.max(0, availableSeats);

  sorted.forEach((request, index) => {
    const fifoPosition = index + 1;
    const windowMatched = getEthiopianWindowSlot(request.requestedDate).key === tripWindowKey;
    if (seatsAllocated + request.seatsRequested <= maxSeats) {
      seatsAllocated += request.seatsRequested;
      priority.push({ request, fifoPosition, windowMatched });
    } else {
      waitlist.push({ request, fifoPosition, windowMatched });
    }
  });

  return {
    priority,
    waitlist,
    seatsAllocated,
    remainingSeats: Math.max(0, maxSeats - seatsAllocated),
  };
}

export function formatDemandTripApprovedSms(params: {
  lang: LanguageCode;
  origin: string;
  destination: string;
  plannedDeparture: Date;
  fareEtb: number;
  fifoPosition: number;
  seatsRequested: number;
}): string {
  const dep = formatEthiopianDateTime(params.plannedDeparture);
  switch (params.lang) {
    case 'AM':
      return `ሳፋር: በጥያቄዎ ቅደም ተከተል (#${params.fifoPosition}) የተፈቀደ ጉዞ ተገኝቷል! ${params.origin} -> ${params.destination} | ሰዓት: ${dep} | ታሪፍ: ${params.fareEtb} ብር። ለ${params.seatsRequested} ወንበር አሁኑኑ በመተግበሪያው ወይም *842# ይያዙ።`;
    case 'AO':
      return `Safar: Tartiiba gaaffii keessaniitiin (#${params.fifoPosition}) imalli mirkanaa'e argameera! ${params.origin} -> ${params.destination} | Yeroo: ${dep} | Gatii: ${params.fareEtb} ETB. Teessoo ${params.seatsRequested}f amma appii ykn *842# irratti qabsiisaa.`;
    case 'EN':
    default:
      return `Safar: An approved trip matches your request (#${params.fifoPosition} in queue)! ${params.origin} -> ${params.destination} | Dep: ${dep} | Fare: ${params.fareEtb} ETB. Book ${params.seatsRequested} seat(s) now in the app or via *842#.`;
  }
}

export interface DemandNotificationRecord {
  id: string;
  tripId: string;
  tripRequestId: string;
  passengerId: string;
  routeId: string;
  origin: string;
  destination: string;
  dateEat: string;
  timeWindow: { key: string; label: string };
  tripDeparture: string;
  fareEtb: number;
  fifoPosition: number;
  seatsRequested: number;
  windowMatched: boolean;
  message: string;
  smsMessageId: string | null;
  sentAt: string;
}

export async function notifyFifoDemandForApprovedTrip(
  tripId: string,
  actor: { id: string; role: string },
) {
  const now = new Date();
  const trip = await db.orm.public.Trip.where({ id: tripId })
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .include('vehicle')
    .include('reservations')
    .first();

  if (!trip || !trip.route || !trip.vehicle) {
    throw Errors.notFound('TRIP_NOT_FOUND', `Trip ${tripId} not found`);
  }

  const origin = trip.route.originStation?.city ?? '';
  const destination = trip.route.destinationStation?.city ?? '';
  const fareEtb = decimalToNumber(trip.route.officialFare);

  let occupiedSeats = 0;
  for (const res of trip.reservations ?? []) {
    if (res.status === 'Confirmed') {
      occupiedSeats += 1;
    } else if (
      res.status === 'Locked' &&
      res.lockedUntil !== null &&
      res.lockedUntil.getTime() > now.getTime()
    ) {
      occupiedSeats += 1;
    }
  }
  const availableSeats = Math.max(0, trip.vehicle.seatCapacity - occupiedSeats);

  const tripDateEat = getEthiopianDate(trip.plannedDeparture);
  const dayBounds = getEthiopianDayBounds(tripDateEat);
  const tripWindow = getEthiopianWindowSlot(trip.plannedDeparture);

  const [candidates, existingLogs] = await Promise.all([
    db.orm.public.TripRequest.where({ routeId: trip.routeId })
      .where((tr) => tr.requestedDate.gte(dayBounds.start))
      .where((tr) => tr.requestedDate.lt(dayBounds.end))
      .include('passenger')
      .orderBy([(tr) => tr.createdAt.asc(), (tr) => tr.id.asc()])
      .all(),
    db.orm.public.AuditLog.where({ entityType: 'DemandNotification' }).all(),
  ]);

  const alreadyNotifiedKeys = new Set(
    existingLogs
      .filter((log) => log.action === 'DEMAND_TRIP_APPROVED_NOTIFIED')
      .map((log) => log.entityId),
  );

  const allocation = orderAndBatchDemandRequests(
    candidates,
    trip.plannedDeparture,
    availableSeats,
  );

  const sent: DemandNotificationRecord[] = [];
  let skippedDuplicates = 0;

  for (const entry of allocation.priority) {
    const req = entry.request;
    const passenger = req.passenger;
    if (!passenger || !passenger.isActive) continue;

    const dedupeKey = `${trip.id}:${req.id}`;
    if (alreadyNotifiedKeys.has(dedupeKey)) {
      skippedDuplicates += 1;
      continue;
    }

    const lang = passenger.preferredLang as LanguageCode;
    const message = formatDemandTripApprovedSms({
      lang,
      origin,
      destination,
      plannedDeparture: trip.plannedDeparture,
      fareEtb,
      fifoPosition: entry.fifoPosition,
      seatsRequested: req.seatsRequested,
    });

    let smsMessageId: string | null = null;
    try {
      const sms = await sendSms({
        to: passenger.phone,
        message,
        lang,
        metadata: {
          type: 'DEMAND_TRIP_APPROVED',
          tripId: trip.id,
          tripRequestId: req.id,
          fifoPosition: entry.fifoPosition,
        },
      });
      smsMessageId = sms.providerMessageId;
    } catch (err) {
      console.error('[DemandNotification] SMS dispatch failed:', err);
    }

    const payload = {
      tripId: trip.id,
      tripRequestId: req.id,
      passengerId: passenger.id,
      routeId: trip.routeId,
      origin,
      destination,
      dateEat: tripDateEat,
      timeWindow: tripWindow,
      tripDeparture: trip.plannedDeparture.toISOString(),
      fareEtb,
      fifoPosition: entry.fifoPosition,
      seatsRequested: req.seatsRequested,
      windowMatched: entry.windowMatched,
      message,
      smsMessageId,
      sentAt: now.toISOString(),
    };

    await logAudit({
      entityType: 'DemandNotification',
      entityId: dedupeKey,
      action: 'DEMAND_TRIP_APPROVED_NOTIFIED',
      newValue: payload,
      actorId: actor.id,
      actorRole: actor.role,
      channel: 'System',
    });

    sent.push({
      id: dedupeKey,
      ...payload,
    });
    alreadyNotifiedKeys.add(dedupeKey);
  }

  return {
    tripId: trip.id,
    routeId: trip.routeId,
    dateEat: tripDateEat,
    timeWindow: tripWindow,
    availableSeats,
    seatsAllocated: allocation.seatsAllocated,
    notifiedCount: sent.length,
    waitlistedCount: allocation.waitlist.length,
    skippedDuplicates,
    notifications: sent,
  };
}

export async function listPassengerDemandNotifications(
  passengerId: string,
): Promise<DemandNotificationRecord[]> {
  const logs = await db.orm.public.AuditLog.where({
    entityType: 'DemandNotification',
  })
    .orderBy((a) => a.id.desc())
    .all();

  const items: DemandNotificationRecord[] = [];
  for (const log of logs) {
    if (log.action !== 'DEMAND_TRIP_APPROVED_NOTIFIED') continue;
    const val = log.newValue as Record<string, unknown> | null;
    if (!val || val['passengerId'] !== passengerId) continue;

    const tw = val['timeWindow'] as { key?: string; label?: string } | undefined;
    items.push({
      id: String(log.id),
      tripId: String(val['tripId'] ?? ''),
      tripRequestId: String(val['tripRequestId'] ?? ''),
      passengerId,
      routeId: String(val['routeId'] ?? ''),
      origin: String(val['origin'] ?? ''),
      destination: String(val['destination'] ?? ''),
      dateEat: String(val['dateEat'] ?? ''),
      timeWindow: {
        key: String(tw?.key ?? ''),
        label: String(tw?.label ?? ''),
      },
      tripDeparture: String(val['tripDeparture'] ?? ''),
      fareEtb: Number(val['fareEtb'] ?? 0),
      fifoPosition: Number(val['fifoPosition'] ?? 0),
      seatsRequested: Number(val['seatsRequested'] ?? 1),
      windowMatched: val['windowMatched'] === true,
      message: String(val['message'] ?? ''),
      smsMessageId: val['smsMessageId'] ? String(val['smsMessageId']) : null,
      sentAt: String(
        val['sentAt'] ??
          (log.createdAt instanceof Date
            ? log.createdAt.toISOString()
            : String(log.createdAt)),
      ),
    });
  }

  return items;
}
