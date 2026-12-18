import { env } from '../config/env.js';
import { appendAuditLog, store } from '../store/memoryStore.js';

export function expireSeatLocks(nowMs: number = Date.now()): number {
  let expiredCount = 0;

  for (const reservation of store.reservations) {
    if (reservation.status !== 'Locked' || !reservation.lockedUntil) {
      continue;
    }

    const expiryMs = Date.parse(reservation.lockedUntil);
    if (Number.isFinite(expiryMs) && expiryMs <= nowMs) {
      reservation.status = 'Expired';
      reservation.lockedUntil = null;
      expiredCount += 1;

      appendAuditLog({
        entityType: 'Reservation',
        entityId: reservation.id,
        action: 'SEAT_LOCK_EXPIRED',
        oldValue: { status: 'Locked', seatLabel: reservation.seatLabel },
        newValue: { status: 'Expired', seatLabel: reservation.seatLabel },
        actorId: 'system-seat-lock-job',
        actorRole: 'SYSTEM',
        channel: 'Scheduler',
      });
    }
  }

  return expiredCount;
}

let timerHandle: NodeJS.Timeout | null = null;

export function startSeatLockJob(): void {
  if (timerHandle) return;
  timerHandle = setInterval(() => {
    expireSeatLocks();
  }, env.SEAT_LOCK_SWEEP_INTERVAL_MS);
  timerHandle.unref();
}

export function stopSeatLockJob(): void {
  if (!timerHandle) return;
  clearInterval(timerHandle);
  timerHandle = null;
}
