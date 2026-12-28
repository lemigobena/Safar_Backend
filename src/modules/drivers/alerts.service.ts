import { db } from '../../config/db.js';
import {
  addDaysToEthiopianDate,
  getEthiopianDate,
  getEthiopianDayBounds,
} from '../../utils/ethiopianTime.js';
import { decimalToNumber } from '../../utils/response.js';

const ALERT_WINDOW_DAYS = 14;
const CORRIDOR_LOOKBACK_DAYS = 30;
const MAX_ALERTS = 50;
const MS_PER_DAY = 24 * 60 * 60_000;
const DEMAND_LEVELS = [10, 20, 40, 80] as const;

type DemandLevel = (typeof DEMAND_LEVELS)[number];

export type DriverAlertType =
  | 'TRIP_APPROVED'
  | 'TRIP_REJECTED'
  | 'QUEUE_APPROVED'
  | 'QUEUE_REJECTED'
  | 'SETTLEMENT_PAID'
  | 'DEMAND_HIGH';

export interface DriverAlert {
  id: string;
  type: DriverAlertType;
  at: string;
  tripId: string | null;
  origin: string;
  destination: string;
  plannedDeparture: string | null;
  approvalCode: string | null;
  reason: string | null;
  amountEtb: number | null;
  seats: number | null;
  date: string | null;
}

export interface DriverAlertsResponse {
  generatedAt: string;
  alerts: DriverAlert[];
}

interface SortableAlert {
  atMs: number;
  alert: DriverAlert;
}

interface RouteWithStations {
  id: string;
  originStation: { city: string } | null;
  destinationStation: { city: string } | null;
}

function extractRouteCities(
  route: RouteWithStations | null | undefined,
): { origin: string; destination: string } | null {
  if (!route?.originStation || !route.destinationStation) {
    return null;
  }
  return {
    origin: route.originStation.city,
    destination: route.destinationStation.city,
  };
}

async function loadApprovalAlerts(
  driverId: string,
  cutoff14Days: Date,
): Promise<SortableAlert[]> {
  const approvals = await db.orm.public.Approval.where((a) =>
    a.decidedAt.gte(cutoff14Days),
  )
    .where((a) => a.trip.some((t) => t.driverId.eq(driverId)))
    .include('trip', (t) =>
      t.include('route', (r) => r.include('originStation').include('destinationStation')),
    )
    .orderBy([(a) => a.decidedAt.desc(), (a) => a.id.asc()])
    .limit(MAX_ALERTS)
    .all();

  const items: SortableAlert[] = [];
  for (const approval of approvals) {
    const trip = approval.trip;
    if (!trip) continue;
    const cities = extractRouteCities(trip.route);
    if (!cities) continue;

    const isApproved = approval.decision === 'Approved';
    items.push({
      atMs: approval.decidedAt.getTime(),
      alert: {
        id: `approval:${approval.id}`,
        type: isApproved ? 'TRIP_APPROVED' : 'TRIP_REJECTED',
        at: approval.decidedAt.toISOString(),
        tripId: approval.tripId,
        origin: cities.origin,
        destination: cities.destination,
        plannedDeparture: trip.plannedDeparture.toISOString(),
        approvalCode: isApproved ? approval.approvalCode : null,
        reason: isApproved ? null : (approval.reason ?? null),
        amountEtb: null,
        seats: null,
        date: null,
      },
    });
  }

  return items;
}

async function loadQueueRequestAlerts(
  driverId: string,
  cutoff14Days: Date,
): Promise<SortableAlert[]> {
  const requests = await db.orm.public.QueueRequest.where({ driverId })
    .where((q) => q.status.in(['Approved', 'Rejected']))
    .where((q) => q.decidedAt.gte(cutoff14Days))
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .orderBy([(q) => q.decidedAt.desc(), (q) => q.id.asc()])
    .limit(MAX_ALERTS)
    .all();

  const items: SortableAlert[] = [];
  for (const request of requests) {
    const cities = extractRouteCities(request.route);
    if (!cities || !request.decidedAt) continue;
    items.push({
      atMs: request.decidedAt.getTime(),
      alert: {
        id: `queue:${request.id}`,
        type: request.status === 'Approved' ? 'QUEUE_APPROVED' : 'QUEUE_REJECTED',
        at: request.decidedAt.toISOString(),
        tripId: request.tripId,
        origin: cities.origin,
        destination: cities.destination,
        plannedDeparture: request.plannedDeparture.toISOString(),
        approvalCode: null,
        reason: request.rejectionReason,
        amountEtb: null,
        seats: null,
        date: null,
      },
    });
  }

  return items;
}

async function loadSettlementAlerts(
  driverId: string,
  cutoff14Days: Date,
): Promise<SortableAlert[]> {
  const settlements = await db.orm.public.DriverSettlement.where({ driverId })
    .where((s) => s.settledAt.gte(cutoff14Days))
    .include('trip', (t) =>
      t.include('route', (r) => r.include('originStation').include('destinationStation')),
    )
    .orderBy([(s) => s.settledAt.desc(), (s) => s.id.asc()])
    .limit(MAX_ALERTS)
    .all();

  const items: SortableAlert[] = [];
  for (const settlement of settlements) {
    const trip = settlement.trip;
    if (!trip) continue;
    const cities = extractRouteCities(trip.route);
    if (!cities) continue;

    items.push({
      atMs: settlement.settledAt.getTime(),
      alert: {
        id: `settlement:${settlement.id}`,
        type: 'SETTLEMENT_PAID',
        at: settlement.settledAt.toISOString(),
        tripId: settlement.tripId,
        origin: cities.origin,
        destination: cities.destination,
        plannedDeparture: trip.plannedDeparture.toISOString(),
        approvalCode: null,
        reason: null,
        amountEtb: decimalToNumber(settlement.amount),
        seats: null,
        date: null,
      },
    });
  }

  return items;
}

async function loadDemandAlerts(
  driverId: string,
  now: Date,
  cutoff14Days: Date,
  cutoff30Days: Date,
): Promise<SortableAlert[]> {
  const recentTrips = await db.orm.public.Trip.where({ driverId })
    .where((t) => t.plannedDeparture.gte(cutoff30Days))
    .include('route')
    .all();

  const corridors = new Map<
    string,
    { originStationId: string; destinationStationId: string }
  >();
  for (const trip of recentTrips) {
    const route = trip.route;
    if (!route) continue;
    const s1 = route.originStationId;
    const s2 = route.destinationStationId;
    const key = s1 < s2 ? `${s1}<->${s2}` : `${s2}<->${s1}`;
    if (!corridors.has(key)) {
      corridors.set(key, { originStationId: s1, destinationStationId: s2 });
    }
  }

  if (corridors.size === 0) {
    return [];
  }

  const corridorPairs = [...corridors.values()];
  const activeRoutes = await db.orm.public.Route.where({ isActive: true })
    .where((r, { fns }) =>
      fns.or(
        ...corridorPairs.flatMap(({ originStationId, destinationStationId }) => [
          fns.and(
            r.originStationId.eq(originStationId),
            r.destinationStationId.eq(destinationStationId),
          ),
          fns.and(
            r.originStationId.eq(destinationStationId),
            r.destinationStationId.eq(originStationId),
          ),
        ]),
      ),
    )
    .include('originStation')
    .include('destinationStation')
    .all();

  if (activeRoutes.length === 0) {
    return [];
  }

  const routeById = new Map(activeRoutes.map((r) => [r.id, r]));
  const activeRouteIds = activeRoutes.map((r) => r.id);

  const todayStr = getEthiopianDate(now);
  const tomorrowStr = addDaysToEthiopianDate(todayStr, 1);
  const todayBounds = getEthiopianDayBounds(todayStr);
  const tomorrowBounds = getEthiopianDayBounds(tomorrowStr);

  const tripRequests = await db.orm.public.TripRequest.where((tr) =>
    tr.routeId.in(activeRouteIds),
  )
    .where((tr) => tr.requestedDate.gte(todayBounds.start))
    .where((tr) => tr.requestedDate.lt(tomorrowBounds.end))
    .orderBy([(tr) => tr.createdAt.asc(), (tr) => tr.id.asc()])
    .all();

  interface RequestGroup {
    routeId: string;
    day: string;
    requests: typeof tripRequests;
  }

  const groups = new Map<string, RequestGroup>();
  for (const req of tripRequests) {
    const day = getEthiopianDate(req.requestedDate);
    const key = `${req.routeId}:${day}`;
    const existing = groups.get(key);
    if (existing) {
      existing.requests.push(req);
    } else {
      groups.set(key, { routeId: req.routeId, day, requests: [req] });
    }
  }

  const items: SortableAlert[] = [];
  for (const group of groups.values()) {
    const route = routeById.get(group.routeId);
    const cities = extractRouteCities(route);
    if (!route || !cities) continue;

    let runningSeats = 0;
    let highestLevel: DemandLevel | null = null;
    let reachedAt: Date | null = null;

    for (const req of group.requests) {
      const prevSeats = runningSeats;
      runningSeats += req.seatsRequested;
      for (const level of DEMAND_LEVELS) {
        if (prevSeats < level && runningSeats >= level) {
          highestLevel = level;
          reachedAt = req.createdAt;
        }
      }
    }

    if (
      highestLevel !== null &&
      reachedAt !== null &&
      reachedAt.getTime() >= cutoff14Days.getTime()
    ) {
      items.push({
        atMs: reachedAt.getTime(),
        alert: {
          id: `demand:${route.id}:${group.day}:${highestLevel}`,
          type: 'DEMAND_HIGH',
          at: reachedAt.toISOString(),
          tripId: null,
          origin: cities.origin,
          destination: cities.destination,
          plannedDeparture: null,
          approvalCode: null,
          reason: null,
          amountEtb: null,
          seats: runningSeats,
          date: group.day,
        },
      });
    }
  }

  return items;
}

/** Builds the driver's alert feed (approvals, queue request answers, settlements, and corridor demand spikes) for the last 14 days. */
export async function getDriverAlerts(
  driverId: string,
  now: Date = new Date(),
): Promise<DriverAlertsResponse> {
  const cutoff14Days = new Date(now.getTime() - ALERT_WINDOW_DAYS * MS_PER_DAY);
  const cutoff30Days = new Date(now.getTime() - CORRIDOR_LOOKBACK_DAYS * MS_PER_DAY);

  const [approvalAlerts, queueAlerts, settlementAlerts, demandAlerts] = await Promise.all([
    loadApprovalAlerts(driverId, cutoff14Days),
    loadQueueRequestAlerts(driverId, cutoff14Days),
    loadSettlementAlerts(driverId, cutoff14Days),
    loadDemandAlerts(driverId, now, cutoff14Days, cutoff30Days),
  ]);

  const combined = [...approvalAlerts, ...queueAlerts, ...settlementAlerts, ...demandAlerts];
  combined.sort((a, b) => {
    const timeDiff = b.atMs - a.atMs;
    if (timeDiff !== 0) return timeDiff;
    return a.alert.id < b.alert.id ? -1 : a.alert.id > b.alert.id ? 1 : 0;
  });

  return {
    generatedAt: now.toISOString(),
    alerts: combined.slice(0, MAX_ALERTS).map((entry) => entry.alert),
  };
}
