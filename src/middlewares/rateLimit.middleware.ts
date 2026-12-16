import type { Request, RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../utils/response.js';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  skip?: (req: Request) => boolean;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * Creates a fixed-window in-memory rate limiter for Express routes.
 * Skipped automatically in test mode unless explicitly opted in via `x-test-rate-limit`.
 */
export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, BucketEntry>();

  return (req, res, next) => {
    const forceInTest = req.headers['x-test-rate-limit'] === '1';
    if (env.NODE_ENV === 'test' && !forceInTest) {
      next();
      return;
    }

    if (options.skip?.(req)) {
      next();
      return;
    }

    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${clientIp}`;

    // Periodic lazy eviction so stale buckets do not accumulate unboundedly.
    if (buckets.size > 5000) {
      for (const [k, entry] of buckets.entries()) {
        if (entry.resetAt <= now) {
          buckets.delete(k);
        }
      }
    }

    const existing = buckets.get(key);
    const active: BucketEntry =
      !existing || existing.resetAt <= now
        ? { count: 0, resetAt: now + options.windowMs }
        : existing;

    active.count += 1;
    buckets.set(key, active);

    const remaining = Math.max(0, options.max - active.count);
    const resetSeconds = Math.max(1, Math.ceil((active.resetAt - now) / 1000));

    res.setHeader('RateLimit-Limit', String(options.max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(resetSeconds));

    if (active.count > options.max) {
      res.setHeader('Retry-After', String(resetSeconds));
      next(
        new AppError(
          429,
          'RATE_LIMIT_EXCEEDED',
          'Too many requests. Please try again later.',
          { retryAfterSeconds: resetSeconds },
        ),
      );
      return;
    }

    next();
  };
}

export const apiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  keyPrefix: 'api',
});

export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 20,
  keyPrefix: 'auth',
});
