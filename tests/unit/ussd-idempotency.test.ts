import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import {
  buildUssdIdempotencyKey,
  createUssdIdempotencyStore,
  resetUssdIdempotencyStore,
  runWithUssdIdempotency,
  USSD_IDEMPOTENCY_MAX_ENTRIES,
  USSD_IDEMPOTENCY_TTL_MS,
} from '../../src/utils/ussdIdempotency.js';

describe('USSD in-memory idempotency store', () => {
  beforeEach(() => {
    resetUssdIdempotencyStore();
  });

  it('uses a 10-minute TTL and 5,000-entry cap without timers', () => {
    assert.equal(USSD_IDEMPOTENCY_TTL_MS, 10 * 60 * 1000);
    assert.equal(USSD_IDEMPOTENCY_MAX_ENTRIES, 5_000);

    const setIntervalSpy = mock.method(globalThis, 'setInterval');
    const setTimeoutSpy = mock.method(globalThis, 'setTimeout');
    try {
      const store = createUssdIdempotencyStore<string>();
      assert.equal(store.size(), 0);
      assert.equal(setIntervalSpy.mock.callCount(), 0);
      assert.equal(setTimeoutSpy.mock.callCount(), 0);
    } finally {
      mock.restoreAll();
    }
  });

  it('caches results by normalizedPhone, sessionId, serviceCode, and text within 10 minutes', async () => {
    let now = 1_000_000;
    const store = createUssdIdempotencyStore<string>({ now: () => now });
    let calls = 0;

    const baseKey = {
      normalizedPhone: '+251911223344',
      sessionId: 'sess-1',
      serviceCode: '*842*4#',
      text: '4*1*1',
    };

    const first = await store.run(baseKey, async () => {
      calls += 1;
      return `res-${calls}`;
    });
    assert.equal(first, 'res-1');
    assert.equal(calls, 1);

    // Repeat within 10 minutes returns cached result without re-running work
    now += USSD_IDEMPOTENCY_TTL_MS - 1;
    const repeat = await store.run(baseKey, async () => {
      calls += 1;
      return `res-${calls}`;
    });
    assert.equal(repeat, 'res-1');
    assert.equal(calls, 1);

    // Different sessionId, phone, serviceCode, or text runs separately
    assert.equal(
      await store.run({ ...baseKey, sessionId: 'sess-2' }, async () => {
        calls += 1;
        return `res-${calls}`;
      }),
      'res-2',
    );
    assert.equal(
      await store.run({ ...baseKey, normalizedPhone: '+251911223355' }, async () => {
        calls += 1;
        return `res-${calls}`;
      }),
      'res-3',
    );
    assert.equal(
      await store.run({ ...baseKey, serviceCode: '*842#' }, async () => {
        calls += 1;
        return `res-${calls}`;
      }),
      'res-4',
    );
    assert.equal(
      await store.run({ ...baseKey, text: '4*1*2' }, async () => {
        calls += 1;
        return `res-${calls}`;
      }),
      'res-5',
    );
    assert.equal(calls, 5);

    // After 10 minutes elapse, the original entry expires and runs again
    now += 1;
    const afterExpiry = await store.run(baseKey, async () => {
      calls += 1;
      return `res-${calls}`;
    });
    assert.equal(afterExpiry, 'res-6');
    assert.equal(calls, 6);
  });

  it('builds collision-free keys across fields containing delimiter characters', () => {
    const k1 = buildUssdIdempotencyKey({
      normalizedPhone: '+251911223344',
      sessionId: 'a|b',
      serviceCode: '*842#',
      text: 'c',
    });
    const k2 = buildUssdIdempotencyKey({
      normalizedPhone: '+251911223344',
      sessionId: 'a',
      serviceCode: 'b|*842#',
      text: 'c',
    });
    assert.notEqual(k1, k2);
  });

  it('shares the in-flight promise for concurrent copies before work starts', async () => {
    const store = createUssdIdempotencyStore<string>();
    let calls = 0;
    let releaseWork!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseWork = resolve;
    });

    const key = {
      normalizedPhone: '+251911223344',
      sessionId: 'sess-conc',
      serviceCode: '*842*4#',
      text: '2*1*1',
    };

    const p1 = store.run(key, async () => {
      calls += 1;
      await gate;
      return 'announced-once';
    });
    const p2 = store.run(key, async () => {
      calls += 1;
      return 'should-not-run';
    });

    // Neither finishes until releaseWork(); both share the stored pending promise.
    releaseWork();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, 'announced-once');
    assert.equal(r2, 'announced-once');
    assert.equal(calls, 1);
  });

  it('forgets failed entries on unexpected errors so retries work', async () => {
    const store = createUssdIdempotencyStore<string>();
    let calls = 0;
    let releaseError!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseError = resolve;
    });

    const key = {
      normalizedPhone: '+251911223344',
      sessionId: 'sess-err',
      serviceCode: '*842*4#',
      text: '4*1*1',
    };

    const p1 = store.run(key, async () => {
      calls += 1;
      await gate;
      throw new Error('Unexpected DB failure');
    });
    const p2 = store.run(key, async () => {
      calls += 1;
      return 'should-not-run';
    });

    releaseError();
    await assert.rejects(p1, /Unexpected DB failure/);
    await assert.rejects(p2, /Unexpected DB failure/);
    assert.equal(calls, 1);
    assert.equal(store.size(), 0);

    // Retry works after unexpected failure
    const retryResult = await store.run(key, async () => {
      calls += 1;
      return 'recovered';
    });
    assert.equal(retryResult, 'recovered');
    assert.equal(calls, 2);
  });

  it('evicts expired entries first, then oldest finished entries, keeping pending work', async () => {
    let now = 10_000;
    const store = createUssdIdempotencyStore<string>({
      ttlMs: 1_000,
      maxEntries: 3,
      now: () => now,
    });

    const key = (id: string) => ({
      normalizedPhone: '+251911223344',
      sessionId: id,
      serviceCode: '*842*4#',
      text: '4*1*1',
    });

    // Entry A finishes at t=10_000 (expires at 11_000)
    await store.run(key('A'), async () => 'A1');
    // Entry B starts at t=10_200 but finishes AFTER C!
    let releaseB!: () => void;
    const bGate = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    now = 10_200;
    const pB = store.run(key('B'), async () => {
      await bGate;
      return 'B1';
    });

    // Entry C finishes at t=10_400 (expires at 11_400)
    now = 10_400;
    await store.run(key('C'), async () => 'C1');

    // Finish B at t=10_600 (expires at 11_600), so finish order is A, C, B
    now = 10_600;
    releaseB();
    await pB;
    assert.equal(store.size(), 3);

    // At t=11_100: A is expired (11_000 <= 11_100), while C and B are live.
    // Adding D should remove expired A and keep C and B.
    now = 11_100;
    let calls = 0;
    await store.run(key('D'), async () => {
      calls += 1;
      return 'D1';
    });
    assert.equal(store.size(), 3);

    // C and B are still cached
    assert.equal(
      await store.run(key('C'), async () => {
        calls += 1;
        return 'C2';
      }),
      'C1',
    );
    assert.equal(
      await store.run(key('B'), async () => {
        calls += 1;
        return 'B2';
      }),
      'B1',
    );
    assert.equal(calls, 1);

    // At t=11_200: C, B, D are all unexpired. Adding E evicts the oldest finished entry (C)!
    now = 11_200;
    await store.run(key('E'), async () => {
      calls += 1;
      return 'E1';
    });
    assert.equal(store.size(), 3);

    // B and D remain cached, while C was evicted and runs again
    assert.equal(
      await store.run(key('B'), async () => {
        calls += 1;
        return 'B3';
      }),
      'B1',
    );
    assert.equal(
      await store.run(key('D'), async () => {
        calls += 1;
        return 'D2';
      }),
      'D1',
    );
    assert.equal(
      await store.run(key('C'), async () => {
        calls += 1;
        return 'C3';
      }),
      'C3',
    );
    assert.equal(calls, 3);
  });

  it('clears the default store via resetUssdIdempotencyStore', async () => {
    let calls = 0;
    const key = {
      normalizedPhone: '+251911223344',
      sessionId: 'default-reset',
      serviceCode: '*842*4#',
      text: '2*1*1',
    };

    assert.equal(
      await runWithUssdIdempotency(key, async () => {
        calls += 1;
        return 'first';
      }),
      'first',
    );
    assert.equal(
      await runWithUssdIdempotency(key, async () => {
        calls += 1;
        return 'cached';
      }),
      'first',
    );
    assert.equal(calls, 1);

    resetUssdIdempotencyStore();
    assert.equal(
      await runWithUssdIdempotency(key, async () => {
        calls += 1;
        return 'after-reset';
      }),
      'after-reset',
    );
    assert.equal(calls, 2);
  });
});
