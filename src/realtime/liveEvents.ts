import type { Response } from 'express';
import { db } from '../config/db.js';
import { isSameCorridor } from '../modules/drivers/assignedRoute.js';

/**
 * Live messages to connected driver apps (Server-Sent Events). A message only says what
 * changed; the app then loads it from the normal endpoints, so no passenger data is sent
 * here and a lost message is repaired by the next refresh.
 *
 * Connections are kept in this process. With several backend processes, the publish
 * functions would need a shared channel such as PostgreSQL LISTEN/NOTIFY.
 */
export type LiveEvent =
  | { type: 'trip'; tripId: string }
  | { type: 'queue-request'; requestId: string }
  | { type: 'demand'; routeId: string };

const HEARTBEAT_MS = 25_000;
/** The app reconnects after this, which checks its sign-in again. */
const MAX_CONNECTION_MS = 15 * 60_000;
const MAX_CONNECTIONS_PER_DRIVER = 5;

const connections = new Map<string, Set<Response>>();

export function openLiveConnection(driverId: string, res: Response): void {
  const own = connections.get(driverId) ?? new Set<Response>();
  connections.set(driverId, own);
  if (own.size >= MAX_CONNECTIONS_PER_DRIVER) {
    const [oldest] = own;
    oldest?.end();
    if (oldest) own.delete(oldest);
  }
  own.add(res);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.write('event: ready\ndata: {}\n\n');

  const heartbeat = setInterval(() => res.write(': still here\n\n'), HEARTBEAT_MS);
  const limit = setTimeout(() => res.end(), MAX_CONNECTION_MS);
  heartbeat.unref();
  limit.unref();

  res.on('close', () => {
    clearInterval(heartbeat);
    clearTimeout(limit);
    own.delete(res);
    if (own.size === 0 && connections.get(driverId) === own) connections.delete(driverId);
  });
}

/** Open connections would otherwise keep the server from stopping. */
export function closeLiveConnections(): void {
  for (const own of connections.values()) {
    for (const res of own) res.end();
  }
}

export function publishToDriver(driverId: string, event: LiveEvent): void {
  for (const res of connections.get(driverId) ?? []) {
    res.write(`event: change\ndata: ${JSON.stringify(event)}\n\n`);
  }
}

/** Live messages are extra: a failure must never break the booking that caused it. */
function inBackground(work: () => Promise<void>): void {
  if (connections.size === 0) return;
  void work().catch((err) => {
    console.error('[LiveEvents] Failed to publish a change:', err);
  });
}

/** Call after the transaction is committed, so the app reads the new state. */
export function publishTripChanged(tripId: string): void {
  inBackground(async () => {
    const trip = await db.orm.public.Trip.where({ id: tripId }).first();
    if (trip) publishToDriver(trip.driverId, { type: 'trip', tripId });
  });
}

export function publishReservationChanged(key: { id: string } | { bookingCode: string }): void {
  inBackground(async () => {
    const reservation = await db.orm.public.Reservation.where(key).first();
    if (reservation) publishTripChanged(reservation.tripId);
  });
}

export function publishDemandChanged(routeId: string): void {
  inBackground(async () => {
    const [route, drivers] = await Promise.all([
      db.orm.public.Route.where({ id: routeId }).first(),
      db.orm.public.Driver.where((d) => d.id.in([...connections.keys()]))
        .include('assignedRoute')
        .all(),
    ]);
    if (!route) return;
    for (const driver of drivers) {
      if (driver.assignedRoute && isSameCorridor(driver.assignedRoute, route)) {
        publishToDriver(driver.id, { type: 'demand', routeId });
      }
    }
  });
}
