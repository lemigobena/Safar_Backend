import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calculateTripDurationMs } from '../../src/utils/tripDuration.js';

describe('calculateTripDurationMs utility', () => {
  it('computes duration from distanceKm at default 50 km/h', () => {
    assert.equal(calculateTripDurationMs(250), 5 * 60 * 60_000);
    assert.equal(calculateTripDurationMs(275), 5.5 * 60 * 60_000);
    assert.equal(calculateTripDurationMs(99), 7_128_000);
  });

  it('uses custom averageSpeedKmh when provided', () => {
    assert.equal(calculateTripDurationMs(120, 60), 2 * 60 * 60_000);
    assert.equal(calculateTripDurationMs(100, 60), 100 * 60_000);
  });

  it('falls back to default duration (240m) when distanceKm is missing or non-positive', () => {
    const fourHoursMs = 240 * 60_000;
    assert.equal(calculateTripDurationMs(null), fourHoursMs);
    assert.equal(calculateTripDurationMs(undefined), fourHoursMs);
    assert.equal(calculateTripDurationMs(0), fourHoursMs);
    assert.equal(calculateTripDurationMs(-25), fourHoursMs);
    assert.equal(calculateTripDurationMs(Number.NaN), fourHoursMs);
  });

  it('uses custom defaultDurationMinutes when distanceKm is absent', () => {
    assert.equal(calculateTripDurationMs(null, 50, 180), 180 * 60_000);
    assert.equal(calculateTripDurationMs(undefined, 80, 90), 90 * 60_000);
  });

  it('rejects non-positive or non-finite speed and default duration', () => {
    assert.throws(() => calculateTripDurationMs(100, 0), RangeError);
    assert.throws(() => calculateTripDurationMs(100, -10), RangeError);
    assert.throws(() => calculateTripDurationMs(100, Number.NaN), RangeError);
    assert.throws(() => calculateTripDurationMs(null, 50, 0), RangeError);
    assert.throws(() => calculateTripDurationMs(null, 50, -30), RangeError);
    assert.throws(() => calculateTripDurationMs(null, 50, Number.POSITIVE_INFINITY), RangeError);
  });
});
