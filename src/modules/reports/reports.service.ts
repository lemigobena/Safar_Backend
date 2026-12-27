import { store, type DailyStationReportEntity } from '../../store/memoryStore.js';
import type { StationReportQuery } from './reports.schema.js';

export function getStationReport(stationId: string, query: StationReportQuery) {
  const rows = store.dailyReports.filter((row) => {
    if (row.stationId !== stationId) return false;
    if (query.from && row.date < query.from) return false;
    if (query.to && row.date > query.to) return false;
    return true;
  });

  let departures = 0;
  let seatsSold = 0;
  let capacity = 0;
  let revenueEtb = 0;
  let flagged = 0;
  let onTimeSum = 0;

  for (const r of rows) {
    departures += r.departures;
    seatsSold += r.seatsSold;
    capacity += r.capacity;
    revenueEtb += r.revenueEtb;
    flagged += r.flagged;
    onTimeSum += r.onTimeRatePct;
  }

  return {
    stationId,
    from: query.from ?? rows[rows.length - 1]?.date ?? null,
    to: query.to ?? rows[0]?.date ?? null,
    totals: {
      days: rows.length,
      departures,
      seatsSold,
      capacity,
      occupancyRatePct: capacity > 0 ? Math.round((seatsSold / capacity) * 100) : 0,
      revenueEtb,
      flagged,
      onTimeRatePct: rows.length > 0 ? Math.round(onTimeSum / rows.length) : 0,
    },
    rows,
  };
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function formatStationReportCsv(rows: DailyStationReportEntity[]): string {
  const header = [
    'Date',
    'Departures',
    'Seats Sold',
    'Capacity',
    'Occupancy (%)',
    'Revenue (ETB)',
    'Flagged',
    'On-Time Rate (%)',
  ].join(',');

  const lines = rows.map((r) => {
    const occ = r.capacity > 0 ? Math.round((r.seatsSold / r.capacity) * 100) : 0;
    return [
      r.date,
      r.departures,
      r.seatsSold,
      r.capacity,
      occ,
      r.revenueEtb,
      r.flagged,
      r.onTimeRatePct,
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [header, ...lines].join('\n');
}

