import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { logAudit } from '../modules/audit/audit.service.js';
import { publishTripChanged } from '../realtime/liveEvents.js';

export interface SeatLockSweepResult {
  expiredCount: number;
  expiredIds: string[];
}

export async function expireStaleSeatLocks(
  now: Date = new Date(),
): Promise<SeatLockSweepResult> {
  const tripIds = new Set<string>();
  const result = await db.transaction(async (tx) => {
    const candidates = await tx.orm.public.Reservation.where({
      status: 'Locked',
    })
      .forUpdate()
      .all();

    const expiredIds: string[] = [];

    for (const res of candidates) {
      if (!res.lockedUntil || res.lockedUntil.getTime() > now.getTime()) {
        continue;
      }

      await tx.orm.public.Reservation.where({ id: res.id }).update({
        status: 'Expired',
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Reservation',
          entityId: res.id,
          action: 'RESERVATION_EXPIRED',
          oldValue: {
            status: 'Locked',
            lockedUntil: res.lockedUntil.toISOString(),
          },
          newValue: { status: 'Expired' },
          actorId: 'seat-lock-job',
          actorRole: 'SYSTEM',
          channel: res.channel,
        },
        tx,
      );

      expiredIds.push(res.id);
      tripIds.add(res.tripId);
    }

    return {
      expiredCount: expiredIds.length,
      expiredIds,
    };
  });
  for (const tripId of tripIds) publishTripChanged(tripId);
  return result;
}

let timer: NodeJS.Timeout | null = null;

export function startSeatLockJob(): void {
  if (timer !== null) return;
  const intervalMs = env.SEAT_LOCK_SWEEP_INTERVAL_SECONDS * 1000;

  timer = setInterval(() => {
    void expireStaleSeatLocks().catch((err) => {
      console.error('[SeatLockJob] Failed to expire stale seat locks:', err);
    });
  }, intervalMs);

  timer.unref();
}

export function stopSeatLockJob(): void {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}
