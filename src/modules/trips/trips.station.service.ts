import { db } from '../../config/db.js';
import type { AuthenticatedUser } from '../../middlewares/auth.middleware.js';
import { getEthiopianDate, getEthiopianDayBounds } from '../../utils/ethiopianTime.js';
import { Errors } from '../../utils/response.js';
import { loadStationTrips, type StationTripView, toStationTrip } from '../station-operators/stationTrip.js';
import type { ListTripsQuery } from './trips.station.schema.js';

/** Station staff see their own station, a Regional Manager their region, a Developer everything. */
async function visibleStationIds(user: AuthenticatedUser): Promise<string[]> {
  if (user.role === 'STATION_OPERATOR' || user.role === 'STATION_MANAGER') {
    return user.stationId ? [user.stationId] : [];
  }
  const stations =
    user.role === 'REGIONAL_MANAGER'
      ? await db.orm.public.Station.where({ regionId: user.regionId ?? '' }).all()
      : await db.orm.public.Station.all();
  return stations.map((s) => s.id);
}

/** Today's trips (Ethiopian time), earliest first. */
export async function listTrips(user: AuthenticatedUser, query: ListTripsQuery): Promise<StationTripView[]> {
  const now = new Date();
  const stationIds = await visibleStationIds(user);
  if (stationIds.length === 0) return [];
  const { start, end } = getEthiopianDayBounds(getEthiopianDate(now));
  const rows = await loadStationTrips()
    .where((t) => t.stationId.in(stationIds))
    .where((t) => t.plannedDeparture.gte(start))
    .where((t) => t.plannedDeparture.lt(end))
    .orderBy((t) => t.plannedDeparture.asc())
    .all();

  const search = query.search?.trim().toLowerCase();
  return rows
    .map((row) => toStationTrip(row, now))
    .filter((trip) => {
      if (query.corridor && !trip.route.toLowerCase().includes(query.corridor.toLowerCase())) return false;
      if (query.plate && !trip.plateNo.toLowerCase().includes(query.plate.toLowerCase())) return false;
      if (query.status === 'Flagged') {
        if (!trip.isFlagged && trip.status !== 'Rejected') return false;
      } else if (query.status && trip.status !== query.status) {
        return false;
      }
      if (!search) return true;
      return `${trip.id} ${trip.route} ${trip.plateNo} ${trip.driverNid} ${trip.driverName} ${trip.approvalCode ?? ''} ${trip.holdCode ?? ''}`
        .toLowerCase()
        .includes(search);
    });
}

export async function getTripById(user: AuthenticatedUser, tripId: string): Promise<StationTripView> {
  const row = await loadStationTrips().where({ id: tripId }).first();
  if (!row || !(await visibleStationIds(user)).includes(row.stationId)) {
    throw Errors.notFound('TRIP_NOT_FOUND', `Trip ${tripId} was not found`);
  }
  return toStationTrip(row, new Date());
}
