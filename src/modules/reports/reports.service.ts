import { db } from '../../config/db.js';
import {
  addDaysToEthiopianDate,
  getEthiopianDate,
  getEthiopianDayBounds,
} from '../../utils/ethiopianTime.js';
import type { StationReportQuery } from './reports.schema.js';
import { addFigures, emptyFigures, figuresOf, hasDeparted } from './tripFigures.js';

const DEFAULT_DAYS = 30;
const ON_TIME_GRACE_MS = 15 * 60_000;

export interface DailyStationReport {
  stationId: string;
  date: string;
  departures: number;
  seatsSold: number;
  capacity: number;
  revenueEtb: number;
  flagged: number;
  onTimeRatePct: number;
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** One row per day that had a departure or a flag, newest first. */
export async function getStationReport(stationId: string, query: StationReportQuery) {
  const now = new Date();
  const to = query.to ?? getEthiopianDate(now);
  const from = query.from ?? addDaysToEthiopianDate(to, 1 - DEFAULT_DAYS);
  const trips = await db.orm.public.Trip.where({ stationId })
    .where((t) => t.plannedDeparture.gte(getEthiopianDayBounds(from).start))
    .where((t) => t.plannedDeparture.lt(getEthiopianDayBounds(to).end))
    .include('vehicle')
    .include('flags')
    .include('reservations', (r) => r.include('payment'))
    .all();

  const departedIds = trips.filter((t) => hasDeparted(t, now)).map((t) => t.id);
  const delays =
    departedIds.length === 0
      ? []
      : await db.orm.public.AuditLog.where({ entityType: 'Trip', action: 'TRIP_DELAY_REPORTED' })
          .where((a) => a.entityId.in(departedIds))
          .all();
  const delayed = new Set(delays.map((a) => a.entityId));

  const days = new Map<string, { figures: ReturnType<typeof emptyFigures>; flagged: number; onTime: number }>();
  for (const trip of trips) {
    const date = getEthiopianDate(trip.plannedDeparture);
    const day = days.get(date) ?? { figures: emptyFigures(), flagged: 0, onTime: 0 };
    days.set(date, day);
    addFigures(day.figures, figuresOf(trip, now));
    if (trip.isFlagged || trip.flags.length > 0) day.flagged += 1;
    const leftLate =
      trip.actualDeparture !== null &&
      trip.actualDeparture.getTime() - trip.plannedDeparture.getTime() > ON_TIME_GRACE_MS;
    if (hasDeparted(trip, now) && !delayed.has(trip.id) && !leftLate) day.onTime += 1;
  }

  const totals = emptyFigures();
  let flagged = 0;
  let onTime = 0;
  const rows: DailyStationReport[] = [];
  for (const [date, day] of [...days].sort(([a], [b]) => b.localeCompare(a))) {
    addFigures(totals, day.figures);
    flagged += day.flagged;
    onTime += day.onTime;
    if (day.figures.departures === 0 && day.flagged === 0) continue;
    rows.push({
      stationId,
      date,
      departures: day.figures.departures,
      seatsSold: day.figures.seatsSold,
      capacity: day.figures.seatsOffered,
      revenueEtb: day.figures.revenueEtb,
      flagged: day.flagged,
      onTimeRatePct: percent(day.onTime, day.figures.departures),
    });
  }

  return {
    stationId,
    from: query.from ?? rows.at(-1)?.date ?? null,
    to: query.to ?? rows[0]?.date ?? null,
    totals: {
      days: rows.length,
      departures: totals.departures,
      seatsSold: totals.seatsSold,
      capacity: totals.seatsOffered,
      occupancyRatePct: percent(totals.seatsSold, totals.seatsOffered),
      revenueEtb: totals.revenueEtb,
      flagged,
      onTimeRatePct: percent(onTime, totals.departures),
    },
    rows,
  };
}

export function formatStationReportCsv(rows: DailyStationReport[]): string {
  const header =
    'Date,Departures,Seats Sold,Capacity,Occupancy (%),Revenue (ETB),Flagged,On-Time Rate (%)';
  const lines = rows.map((r) =>
    [
      r.date,
      r.departures,
      r.seatsSold,
      r.capacity,
      percent(r.seatsSold, r.capacity),
      r.revenueEtb,
      r.flagged,
      r.onTimeRatePct,
    ].join(','),
  );
  return [header, ...lines].join('\n');
}
