/**
 * In-memory idempotency store for mutating USSD requests (announce, delay, cancel).
 *
 * NOTE: This store lives in process memory on a single Node.js instance.
 * Running several backend servers behind a load balancer would require a shared
 * store (such as Redis) so retries routed to different instances are deduplicated.
 */

export const USSD_IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
export const USSD_IDEMPOTENCY_MAX_ENTRIES = 5_000;

export interface UssdIdempotencyKeyParts {
  normalizedPhone: string;
  sessionId: string;
  serviceCode: string;
  text: string;
}

type CacheEntry<T> =
  | {
      status: 'pending';
      promise: Promise<T>;
    }
  | {
      status: 'resolved';
      value: T;
      expiresAt: number;
    };

export interface UssdIdempotencyStoreOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

export interface UssdIdempotencyStore<T> {
  run: (keyParts: UssdIdempotencyKeyParts, work: () => Promise<T>) => Promise<T>;
  reset: () => void;
  size: () => number;
}

export function buildUssdIdempotencyKey(parts: UssdIdempotencyKeyParts): string {
  return JSON.stringify([
    parts.normalizedPhone,
    parts.sessionId,
    parts.serviceCode,
    parts.text,
  ]);
}

export function createUssdIdempotencyStore<T>(
  options: UssdIdempotencyStoreOptions = {},
): UssdIdempotencyStore<T> {
  const ttlMs = options.ttlMs ?? USSD_IDEMPOTENCY_TTL_MS;
  const maxEntries = Math.max(1, options.maxEntries ?? USSD_IDEMPOTENCY_MAX_ENTRIES);
  const nowFn = options.now ?? (() => Date.now());
  const entries = new Map<string, CacheEntry<T>>();

  function pruneExpired(now: number): void {
    for (const [k, entry] of entries) {
      if (entry.status === 'resolved' && entry.expiresAt <= now) {
        entries.delete(k);
      }
    }
  }

  function evictIfNeeded(now: number): void {
    if (entries.size < maxEntries) return;
    pruneExpired(now);
    if (entries.size < maxEntries) return;

    for (const [k, entry] of entries) {
      if (entry.status === 'resolved') {
        entries.delete(k);
        if (entries.size < maxEntries) {
          return;
        }
      }
    }
  }

  function run(keyParts: UssdIdempotencyKeyParts, work: () => Promise<T>): Promise<T> {
    const now = nowFn();
    const key = buildUssdIdempotencyKey(keyParts);
    const existing = entries.get(key);

    if (existing) {
      if (existing.status === 'pending') {
        return existing.promise;
      }
      if (existing.expiresAt > now) {
        return Promise.resolve(existing.value);
      }
      entries.delete(key);
    }

    evictIfNeeded(now);

    let entryRef: CacheEntry<T>;

    const promise = Promise.resolve()
      .then(() => work())
      .then(
        (value) => {
          const current = entries.get(key);
          if (current === entryRef) {
            // Re-insert on completion so Map order tracks finished order for eviction.
            entries.delete(key);
            entries.set(key, {
              status: 'resolved',
              value,
              expiresAt: nowFn() + ttlMs,
            });
          }
          return value;
        },
        (err) => {
          const current = entries.get(key);
          if (current === entryRef) {
            entries.delete(key);
          }
          throw err;
        },
      );

    entryRef = { status: 'pending', promise };
    entries.set(key, entryRef);
    return promise;
  }

  return {
    run,
    reset: () => entries.clear(),
    size: () => entries.size,
  };
}

const defaultUssdIdempotencyStore = createUssdIdempotencyStore<unknown>();

export function runWithUssdIdempotency<T>(
  keyParts: UssdIdempotencyKeyParts,
  work: () => Promise<T>,
): Promise<T> {
  return defaultUssdIdempotencyStore.run(keyParts, work) as Promise<T>;
}

export function resetUssdIdempotencyStore(): void {
  defaultUssdIdempotencyStore.reset();
}
