import { db } from '../../config/db.js';
import { addDaysToEthiopianDate, getEthiopianDate, getEthiopianDayBounds } from '../../utils/ethiopianTime.js';
import { Errors } from '../../utils/response.js';
import { findDelayedTrips, hasDeparted, leftOnTime } from '../reports/tripFigures.js';
import type { FederalReportQuery } from './federal-managers.schema.js';

const FAILED_LOGIN = /_LOGIN_(FAILED|LOCKED|BLOCKED)$/;
const BUSIEST_CORRIDORS = 5;
const DAY_MS = 86_400_000;

/**
 * Everything in this file is a total for a region or for the country. Nothing in a result may identify
 * a station, vehicle, driver, passenger or single trip. Seat sales and money are left out on purpose:
 * they are not part of the Federal Manager's role.
 */
interface TripCounts {
  departures: number;
  /** Departures to a station in another region. */
  interRegional: number;
  /** Departures with no reported delay that left within 15 minutes of the planned time. */
  onTime: number;
  cancelled: number;
}

const noTrips = (): TripCounts => ({ departures: 0, interRegional: 0, onTime: 0, cancelled: 0 });

function add(total: TripCounts, extra: TripCounts): void {
  for (const key of Object.keys(total) as (keyof TripCounts)[]) total[key] += extra[key];
}

/** The regions a report covers, and which region each station is in. */
async function loadScope(regionId?: string) {
  const [allRegions, stations] = await Promise.all([
    db.orm.public.Region.orderBy((r) => r.name.asc()).all(),
    db.orm.public.Station.all(),
  ]);
  const regions = allRegions.filter((r) => !regionId || r.id === regionId);
  if (regionId && regions.length === 0) throw Errors.notFound('REGION_NOT_FOUND', 'Region not found');
  return {
    regions,
    stations: stations.filter((s) => !regionId || s.regionId === regionId),
    regionName: new Map(allRegions.map((r) => [r.id, r.name])),
    regionOfStation: new Map(stations.map((s) => [s.id, s.regionId])),
  };
}

type Scope = Awaited<ReturnType<typeof loadScope>>;

/** Rows for pairs of regions, such as "Oromia to Sidama". */
function regionPairs<T>(regionName: Map<string, string>, empty: () => T) {
  const pairs = new Map<string, { from: string; to: string; value: T }>();
  return {
    pairs,
    get(fromId: string, toId: string): T {
      const key = `${fromId}|${toId}`;
      let pair = pairs.get(key);
      if (!pair) {
        pair = { from: regionName.get(fromId)!, to: regionName.get(toId)!, value: empty() };
        pairs.set(key, pair);
      }
      return pair.value;
    },
  };
}

const byName = (a: { from: string; to: string }, b: { from: string; to: string }) =>
  a.from.localeCompare(b.from) || a.to.localeCompare(b.to);

/**
 * Counts trips planned between two Ethiopian calendar dates, both included.
 * A trip counts under the region of the station it leaves from.
 */
async function countTrips(scope: Scope, from: string, to: string) {
  const now = new Date();
  const stationIds = scope.stations.map((s) => s.id);
  const trips =
    stationIds.length === 0
      ? []
      : await db.orm.public.Trip.where((t) => t.stationId.in(stationIds))
          .where((t) => t.plannedDeparture.gte(getEthiopianDayBounds(from).start))
          .where((t) => t.plannedDeparture.lt(getEthiopianDayBounds(to).end))
          .include('route')
          .all();
  const delayed = await findDelayedTrips(trips.filter((t) => hasDeparted(t, now)).map((t) => t.id));

  const totals = noTrips();
  const byRegion = new Map(scope.regions.map((r) => [r.id, noTrips()]));
  const byPair = regionPairs(scope.regionName, noTrips);
  const byDay = new Map<string, TripCounts>();
  for (let date = from; date <= to; date = addDaysToEthiopianDate(date, 1)) byDay.set(date, noTrips());

  for (const trip of trips) {
    const route = trip.route!;
    const origin = scope.regionOfStation.get(trip.stationId)!;
    // Drivers may run a route in both directions, so the far end is whichever station it did not leave from.
    const farStationId =
      route.destinationStationId === trip.stationId ? route.originStationId : route.destinationStationId;
    const destination = scope.regionOfStation.get(farStationId)!;
    const departed = hasDeparted(trip, now);
    const counts: TripCounts = {
      departures: departed ? 1 : 0,
      interRegional: departed && origin !== destination ? 1 : 0,
      onTime: departed && leftOnTime(trip, delayed) ? 1 : 0,
      cancelled: trip.status === 'Cancelled' ? 1 : 0,
    };
    add(totals, counts);
    add(byRegion.get(origin)!, counts);
    add(byDay.get(getEthiopianDate(trip.plannedDeparture))!, counts);
    add(byPair.get(origin, destination), counts);
  }

  return { totals, byRegion, byPair, byDay };
}

function corridorsOf({ byPair }: Awaited<ReturnType<typeof countTrips>>) {
  return [...byPair.pairs.values()]
    .filter(({ from, to, value }) => from !== to && value.departures + value.cancelled > 0)
    .map(({ from, to, value }) => ({ from, to, ...value }))
    .sort((a, b) => b.departures - a.departures || byName(a, b));
}

/** Where passengers asked to travel, next to the trips that ran the same way. */
async function countDemand(scope: Scope, trips: Awaited<ReturnType<typeof countTrips>>, from: string, to: string) {
  const requests = await db.orm.public.TripRequest.where((r) =>
    r.requestedDate.gte(getEthiopianDayBounds(from).start),
  )
    .where((r) => r.requestedDate.lt(getEthiopianDayBounds(to).end))
    .include('route')
    .all();
  const inScope = new Set(scope.regions.map((r) => r.id));
  const demand = regionPairs(scope.regionName, () => ({ requests: 0, seatsRequested: 0, departures: 0 }));
  for (const request of requests) {
    const origin = scope.regionOfStation.get(request.route!.originStationId)!;
    if (!inScope.has(origin)) continue;
    const destination = scope.regionOfStation.get(request.route!.destinationStationId)!;
    const row = demand.get(origin, destination);
    row.requests += 1;
    row.seatsRequested += request.seatsRequested;
    row.departures = trips.byPair.get(origin, destination).departures;
  }
  return [...demand.pairs.values()]
    .map(({ from, to, value }) => ({ from, to, ...value }))
    .sort((a, b) => b.seatsRequested - a.seatsRequested || byName(a, b));
}

/** Vehicle checks and driver licences as they are now. A driver counts where they were registered. */
async function countSafety(scope: Scope) {
  const now = new Date();
  const drivers = await db.orm.public.Driver.include('vehicles').include('registeredByOperator').all();
  const rows = new Map(
    scope.regions.map((r) => [
      r.id,
      { region: r.name, vehicles: 0, passed: 0, pending: 0, suspended: 0, drivers: 0, expiredLicences: 0 },
    ]),
  );
  for (const driver of drivers) {
    const row = rows.get(scope.regionOfStation.get(driver.registeredByOperator!.assignedStationId)!);
    if (!row) continue;
    for (const { capabilityStatus } of driver.vehicles) {
      row.vehicles += 1;
      row[capabilityStatus] += 1;
    }
    if (!driver.isActive) continue;
    row.drivers += 1;
    if (driver.licenseExpiry <= now) row.expiredLicences += 1;
  }
  return [...rows.values()];
}

/** Which regions have stations but nobody to run them, as of now. */
async function countCoverage(scope: Scope, regionalManagers: { regionId: string; isActive: boolean }[]) {
  const stationManagers = await db.orm.public.StationManager.where({ isActive: true }).all();
  const managed = new Set(stationManagers.map((m) => m.stationId));
  return scope.regions.map((r) => {
    const stations = scope.stations.filter((s) => s.regionId === r.id && s.isActive);
    return {
      region: r.name,
      activeManagers: countActive(regionalManagers, r.id),
      stations: stations.length,
      stationsWithoutManager: stations.filter((s) => !managed.has(s.id)).length,
    };
  });
}

const countActive = (managers: { regionId: string; isActive: boolean }[], regionId: string) =>
  managers.filter((m) => m.isActive && m.regionId === regionId).length;

export async function getFederalOverview(now = new Date()) {
  const today = getEthiopianDate(now);
  const scope = await loadScope();
  const [day, week, managers] = await Promise.all([
    countTrips(scope, today, today),
    countTrips(scope, addDaysToEthiopianDate(today, -6), today),
    db.orm.public.RegionalManager.all(),
  ]);
  const activeManagers = managers.filter((m) => m.isActive).length;
  return {
    today: day.totals,
    activeManagers,
    suspendedManagers: managers.length - activeManagers,
    regions: scope.regions.map((r) => ({
      regionId: r.id,
      region: r.name,
      ...day.byRegion.get(r.id)!,
      activeManagers: countActive(managers, r.id),
    })),
    corridors: corridorsOf(week)
      .filter((c) => c.departures > 0)
      .slice(0, BUSIEST_CORRIDORS),
  };
}

export async function getFederalReport({ from, to, regionId }: FederalReportQuery) {
  const scope = await loadScope(regionId);
  const length = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
  const [trips, before, managers, actions] = await Promise.all([
    countTrips(scope, from, to),
    countTrips(scope, addDaysToEthiopianDate(from, -length), addDaysToEthiopianDate(from, -1)),
    db.orm.public.RegionalManager.orderBy((m) => m.name.asc()).all(),
    db.orm.public.AuditLog.where({ actorRole: 'REGIONAL_MANAGER' })
      .where((a) => a.createdAt.gte(getEthiopianDayBounds(from).start))
      .where((a) => a.createdAt.lt(getEthiopianDayBounds(to).end))
      .orderBy((a) => a.id.asc())
      .all(),
  ]);
  const [demand, safety, coverage] = await Promise.all([
    countDemand(scope, trips, from, to),
    countSafety(scope),
    countCoverage(scope, managers),
  ]);
  const inScope = new Set(scope.regions.map((r) => r.id));

  return {
    from,
    to,
    regionId: regionId ?? '',
    totals: trips.totals,
    /** The same number of days just before `from`. */
    previous: before.totals,
    days: [...trips.byDay].map(([date, counts]) => ({ date, ...counts })),
    regions: scope.regions.map((r) => ({ regionId: r.id, region: r.name, ...trips.byRegion.get(r.id)! })),
    corridors: corridorsOf(trips),
    demand,
    safety,
    coverage,
    managers: managers
      .filter((m) => inScope.has(m.regionId))
      .map((m) => {
        // A failed sign-in may not have been the manager, so it is not activity.
        const own = actions.filter((a) => a.actorId === m.id && !FAILED_LOGIN.test(a.action));
        return {
          id: m.id,
          name: m.name,
          region: scope.regionName.get(m.regionId)!,
          isActive: m.isActive,
          assigned: own.filter((a) => a.action === 'SUBORDINATE_CREATED').length,
          removed: own.filter((a) => a.action === 'SUBORDINATE_DEACTIVATED').length,
          lastActionAt: own.at(-1)?.createdAt.toISOString() ?? null,
        };
      }),
  };
}
