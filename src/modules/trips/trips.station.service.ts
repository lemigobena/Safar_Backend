import { store, type TripEntity } from '../../store/memoryStore.js';
import { AppError } from '../../utils/response.js';
import type { ListTripsQuery } from './trips.station.schema.js';

export function listTrips(query: ListTripsQuery): TripEntity[] {
  return store.trips.filter((trip) => {
    if (query.corridor && !trip.route.toLowerCase().includes(query.corridor.toLowerCase())) {
      return false;
    }
    if (query.plate && !trip.plateNo.toLowerCase().includes(query.plate.toLowerCase())) {
      return false;
    }
    if (query.status) {
      if (query.status === 'Flagged') {
        if (!trip.isFlagged && trip.status !== 'Rejected') return false;
      } else if (trip.status !== query.status) {
        return false;
      }
    }
    if (query.search) {
      const q = query.search.trim().toLowerCase();
      const hay = `${trip.id} ${trip.route} ${trip.plateNo} ${trip.driverNid} ${trip.driverName} ${trip.approvalCode ?? ''} ${trip.holdCode ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function getTripById(tripId: string): TripEntity {
  const trip = store.trips.find((t) => t.id === tripId);
  if (!trip) {
    throw new AppError(404, 'TRIP_NOT_FOUND', `Trip ${tripId} was not found`);
  }
  return trip;
}
