import { db } from '../../config/db.js';
import { addDaysToEthiopianDate, getEthiopianDate, getEthiopianDayBounds } from '../../utils/ethiopianTime.js';
import { Errors } from '../../utils/response.js';
import { addFigures, emptyFigures, type Figures, figuresOf } from '../reports/tripFigures.js';
import type { FederalReportQuery } from './federal-managers.schema.js';

const FAILED_LOGIN = /_LOGIN_(FAILED|LOCKED|BLOCKED)$/;
const BUSIEST_CORRIDORS = 5;

/**
 * Totals for trips planned between two Ethiopian calendar dates, both included.
 * A trip counts under the region of the station it leaves from. Nothing in the result may
 * identify a station, vehicle, driver, passenger or single trip.
 */
async function collectFigures(from: string, to: string, regionId?: string) {
  const [regions, stations] = await Promise.all([
    db.orm.public.Region.orderBy((r) => r.name.asc()).all(),
    db.orm.public.Station.all(),
  ]);
  const inScope = regions.filter((r) => !regionId || r.id === regionId);
  if (regionId && inScope.length === 0) throw Errors.notFound('REGION_NOT_FOUND', 'Region not found');

  const regionOfStation = new Map(stations.map((s) => [s.id, s.regionId]));
  const scopedStationIds = stations.filter((s) => !regionId || s.regionId === regionId).map((s) => s.id);

  const now = new Date();
  const totals = emptyFigures();
  const byRegion = new Map(inScope.map((r) => [r.id, emptyFigures()]));
  const byCorridor = new Map<string, { from: string; to: string; figures: Figures }>();
  const byDay = new Map<string, Figures>();
  for (let date = from; date <= to; date = addDaysToEthiopianDate(date, 1)) byDay.set(date, emptyFigures());

  const trips =
    scopedStationIds.length === 0
      ? []
      : await db.orm.public.Trip.where((t) => t.stationId.in(scopedStationIds))
          .where((t) => t.plannedDeparture.gte(getEthiopianDayBounds(from).start))
          .where((t) => t.plannedDeparture.lt(getEthiopianDayBounds(to).end))
          .include('route')
          .include('vehicle')
          .include('reservations', (r) => r.include('payment'))
          .all();

  const regionName = new Map(regions.map((r) => [r.id, r.name]));
  for (const trip of trips) {
    const origin = regionOfStation.get(trip.stationId)!;
    // Drivers may run a route in both directions, so the far end is whichever station it did not leave from.
    const farStationId =
      trip.route.destinationStationId === trip.stationId ? trip.route.originStationId : trip.route.destinationStationId;
    const destination = regionOfStation.get(farStationId)!;
    const isInterRegional = origin !== destination;
    const figures = figuresOf(trip, now, isInterRegional);

    addFigures(totals, figures);
    addFigures(byRegion.get(origin)!, figures);
    addFigures(byDay.get(getEthiopianDate(trip.plannedDeparture))!, figures);
    if (isInterRegional) {
      const key = `${origin}|${destination}`;
      const corridor = byCorridor.get(key) ?? {
        from: regionName.get(origin)!,
        to: regionName.get(destination)!,
        figures: emptyFigures(),
      };
      addFigures(corridor.figures, figures);
      byCorridor.set(key, corridor);
    }
  }

  return {
    totals,
    regions: inScope.map((r) => ({ regionId: r.id, region: r.name, ...byRegion.get(r.id)! })),
    corridors: [...byCorridor.values()]
      .map(({ figures, ...ends }) => ({ ...ends, ...figures }))
      .filter((c) => c.departures > 0 || c.refunds > 0)
      .sort((a, b) => b.departures - a.departures || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    days: [...byDay].map(([date, figures]) => ({ date, ...figures })),
  };
}

type Collected = Awaited<ReturnType<typeof collectFigures>>;

function withActiveManagers(regions: Collected['regions'], managers: { regionId: string; isActive: boolean }[]) {
  return regions.map((r) => ({
    ...r,
    activeManagers: managers.filter((m) => m.isActive && m.regionId === r.regionId).length,
  }));
}

export async function getFederalOverview(now = new Date()) {
  const today = getEthiopianDate(now);
  const [day, week, managers] = await Promise.all([
    collectFigures(today, today),
    collectFigures(addDaysToEthiopianDate(today, -6), today),
    db.orm.public.RegionalManager.all(),
  ]);
  const activeManagers = managers.filter((m) => m.isActive).length;
  return {
    today: day.totals,
    activeManagers,
    suspendedManagers: managers.length - activeManagers,
    regions: withActiveManagers(day.regions, managers),
    corridors: week.corridors.filter((c) => c.departures > 0).slice(0, BUSIEST_CORRIDORS),
  };
}

export async function getFederalReport({ from, to, regionId }: FederalReportQuery) {
  const [figures, managers, actions] = await Promise.all([
    collectFigures(from, to, regionId),
    db.orm.public.RegionalManager.orderBy((m) => m.name.asc()).all(),
    db.orm.public.AuditLog.where({ actorRole: 'REGIONAL_MANAGER' })
      .where((a) => a.createdAt.gte(getEthiopianDayBounds(from).start))
      .where((a) => a.createdAt.lt(getEthiopianDayBounds(to).end))
      .orderBy((a) => a.id.asc())
      .all(),
  ]);
  const regionName = new Map(figures.regions.map((r) => [r.regionId, r.region]));

  return {
    from,
    to,
    regionId: regionId ?? '',
    totals: figures.totals,
    days: figures.days,
    regions: withActiveManagers(figures.regions, managers),
    corridors: figures.corridors,
    managers: managers
      .filter((m) => regionName.has(m.regionId))
      .map((m) => {
        // A failed sign-in may not have been the manager, so it is not activity.
        const own = actions.filter((a) => a.actorId === m.id && !FAILED_LOGIN.test(a.action));
        return {
          id: m.id,
          name: m.name,
          region: regionName.get(m.regionId)!,
          isActive: m.isActive,
          assigned: own.filter((a) => a.action === 'SUBORDINATE_CREATED').length,
          removed: own.filter((a) => a.action === 'SUBORDINATE_DEACTIVATED').length,
          lastActionAt: own.at(-1)?.createdAt.toISOString() ?? null,
        };
      }),
  };
}
