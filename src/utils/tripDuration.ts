export const DEFAULT_TRIP_AVERAGE_SPEED_KMH = 50;
export const DEFAULT_TRIP_DURATION_MINUTES = 240;

/**
 * Calculates trip journey duration in milliseconds from route distance (km) and average speed (km/h),
 * falling back to `defaultDurationMinutes` when distance is absent or non-positive.
 */
export function calculateTripDurationMs(
  distanceKm: number | null | undefined,
  averageSpeedKmh: number = DEFAULT_TRIP_AVERAGE_SPEED_KMH,
  defaultDurationMinutes: number = DEFAULT_TRIP_DURATION_MINUTES,
): number {
  if (!Number.isFinite(averageSpeedKmh) || averageSpeedKmh <= 0) {
    throw new RangeError('averageSpeedKmh must be a positive finite number');
  }
  if (!Number.isFinite(defaultDurationMinutes) || defaultDurationMinutes <= 0) {
    throw new RangeError('defaultDurationMinutes must be a positive finite number');
  }

  if (
    distanceKm === null ||
    distanceKm === undefined ||
    !Number.isFinite(distanceKm) ||
    distanceKm <= 0
  ) {
    return Math.round(defaultDurationMinutes * 60_000);
  }

  return Math.round((distanceKm / averageSpeedKmh) * 3_600_000);
}
