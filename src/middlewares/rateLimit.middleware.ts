import type { Request, RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError, normalizeEthiopianPhone, sendError } from '../utils/response.js';

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  skip?: (req: Request) => boolean;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const PRUNE_THRESHOLD = 1_000;

function pruneExpiredBuckets(buckets: Map<string, RateLimitBucket>, now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

function getClientIp(req: Request): string {
  // Rely on Express's req.ip so X-Forwarded-For is trusted only when Express trust proxy is configured.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function extractNormalizedPhone(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const rawPhone = (body as Record<string, unknown>)['phone'];
  if (typeof rawPhone !== 'string') return null;
  const trimmed = rawPhone.trim();
  if (trimmed.length === 0) return null;
  return normalizeEthiopianPhone(trimmed);
}

function getActiveBucket(
  buckets: Map<string, RateLimitBucket>,
  key: string,
  now: number,
  windowMs: number,
): RateLimitBucket {
  const existing = buckets.get(key);
  if (existing && existing.resetAt > now) {
    return existing;
  }
  const fresh: RateLimitBucket = {
    count: 0,
    resetAt: now + windowMs,
  };
  buckets.set(key, fresh);
  return fresh;
}

/**
 * Creates a fixed-window in-memory rate limiter for Express routes.
 * Skipped automatically in test mode unless explicitly opted in via `x-test-rate-limit`.
 */
export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, RateLimitBucket>();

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
    const key = `${options.keyPrefix}:${getClientIp(req)}`;

    if (buckets.size > 5000) {
      pruneExpiredBuckets(buckets, now);
    }

    const active = getActiveBucket(buckets, key, now, options.windowMs);
    active.count += 1;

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
  max: env.NODE_ENV === 'production' ? 120 : 1200,
  keyPrefix: 'api',
});

export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  max: 20,
  keyPrefix: 'auth',
});

export interface LoginRateLimiterOptions {
  windowMs?: number;
  maxPerIpPhone?: number;
  maxPerIp?: number;
  now?: () => number;
}

export interface LoginRateLimiter {
  middleware: RequestHandler;
  reset: () => void;
  prune: (now?: number) => void;
}

/**
 * Creates an in-memory login rate limiter enforcing both per-(IP, phone) and per-IP caps.
 */
export function createLoginRateLimiter(options: LoginRateLimiterOptions = {}): LoginRateLimiter {
  const ipBuckets = new Map<string, RateLimitBucket>();
  const ipPhoneBuckets = new Map<string, RateLimitBucket>();

  const prune = (now: number = options.now ? options.now() : Date.now()): void => {
    pruneExpiredBuckets(ipBuckets, now);
    pruneExpiredBuckets(ipPhoneBuckets, now);
  };

  const reset = (): void => {
    ipBuckets.clear();
    ipPhoneBuckets.clear();
  };

  const middleware: RequestHandler = (req, res, next) => {
    const windowMs = options.windowMs ?? env.LOGIN_RATE_LIMIT_WINDOW_MS;
    const maxPerIp = options.maxPerIp ?? env.LOGIN_RATE_LIMIT_PER_IP;
    const maxPerIpPhone = options.maxPerIpPhone ?? env.LOGIN_RATE_LIMIT_PER_IP_PHONE;
    const now = options.now ? options.now() : Date.now();

    if (ipBuckets.size > PRUNE_THRESHOLD) {
      pruneExpiredBuckets(ipBuckets, now);
    }
    if (ipPhoneBuckets.size > PRUNE_THRESHOLD) {
      pruneExpiredBuckets(ipPhoneBuckets, now);
    }

    const sendRateLimited = (resetAt: number) => {
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      sendError(res, 429, 'RATE_LIMITED', 'Too many login attempts. Please try again later.');
    };

    const ip = getClientIp(req);
    const ipBucket = getActiveBucket(ipBuckets, ip, now, windowMs);
    if (ipBucket.count >= maxPerIp) {
      sendRateLimited(ipBucket.resetAt);
      return;
    }

    const phone = extractNormalizedPhone(req.body);
    let ipPhoneBucket: RateLimitBucket | null = null;
    if (phone !== null) {
      const ipPhoneKey = `${ip}|${phone}`;
      ipPhoneBucket = getActiveBucket(ipPhoneBuckets, ipPhoneKey, now, windowMs);
      if (ipPhoneBucket.count >= maxPerIpPhone) {
        sendRateLimited(ipPhoneBucket.resetAt);
        return;
      }
    }

    ipBucket.count += 1;
    if (ipPhoneBucket !== null) {
      ipPhoneBucket.count += 1;
    }

    next();
  };

  return { middleware, reset, prune };
}

const defaultLoginRateLimiter = createLoginRateLimiter();

const cleanupTimer = setInterval(() => {
  defaultLoginRateLimiter.prune(Date.now());
}, Math.max(1_000, env.LOGIN_RATE_LIMIT_WINDOW_MS));
cleanupTimer.unref();

export const loginRateLimit: RequestHandler = defaultLoginRateLimiter.middleware;

export function resetLoginRateLimit(): void {
  defaultLoginRateLimiter.reset();
}
