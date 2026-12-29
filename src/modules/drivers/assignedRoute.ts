import { db } from '../../config/db.js';
import { Errors } from '../../utils/response.js';

interface RouteEnds {
  originStationId: string;
  destinationStationId: string;
}

/** A driver is registered on one route and drives it in both directions. */
export function isSameCorridor(a: RouteEnds, b: RouteEnds): boolean {
  return (
    (a.originStationId === b.originStationId &&
      a.destinationStationId === b.destinationStationId) ||
    (a.originStationId === b.destinationStationId && a.destinationStationId === b.originStationId)
  );
}

/** The driver's registered route first, then its way back; only active ones. */
export async function getDriverRoutes(driverId: string) {
  const driver = await db.orm.public.Driver.where({ id: driverId })
    .include('assignedRoute')
    .first();
  const assigned = driver?.assignedRoute;
  if (!assigned) return [];

  const routes = await db.orm.public.Route.where({ isActive: true })
    .where((r) => r.originStationId.in([assigned.originStationId, assigned.destinationStationId]))
    .include('originStation')
    .include('destinationStation')
    .all();
  return routes
    .filter((r) => isSameCorridor(r, assigned))
    .sort((a, b) => Number(b.id === assigned.id) - Number(a.id === assigned.id));
}

export async function assertDriverMayUseRoute(
  assignedRouteId: string | null,
  route: RouteEnds,
): Promise<void> {
  const assigned = assignedRouteId
    ? await db.orm.public.Route.where({ id: assignedRouteId }).first()
    : null;
  if (!assigned) {
    throw Errors.forbidden(
      'ROUTE_NOT_ASSIGNED',
      'No route is registered for this driver. Visit a Station Operator.',
    );
  }
  if (!isSameCorridor(assigned, route)) {
    throw Errors.forbidden(
      'ROUTE_NOT_ALLOWED',
      'Drivers can only use the route they are registered on',
    );
  }
}
