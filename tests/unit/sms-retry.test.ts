import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { setSmsSenderOverride } from '../../src/adapters/sms.js';
import {
  clearSmsRetryQueue,
  getQueuedSmsCount,
  SMS_RETRY_DELAYS_MS,
  sendSmsOrRetry,
} from '../../src/adapters/smsRetry.js';

const PHONE = '+251911000000';
const message = (text: string) => ({ to: PHONE, message: text, lang: 'EN' as const });
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('SMS retry queue (FR-14)', () => {
  let tried: string[];
  let failures: number;
  let logs: unknown[][];

  beforeEach(() => {
    tried = [];
    failures = 0;
    logs = [];
    mock.timers.enable({ apis: ['setTimeout'] });
    mock.method(console, 'error', (...args: unknown[]) => {
      logs.push(args);
    });
    setSmsSenderOverride(async (params) => {
      tried.push(params.message);
      if (failures > 0) {
        failures -= 1;
        throw new Error(`gateway error for ${params.to}`);
      }
      return {
        providerMessageId: 'SMS-1',
        to: params.to,
        lang: params.lang,
        message: params.message,
        delivered: true,
        mode: 'simulated',
        sentAt: new Date(0).toISOString(),
      };
    });
  });

  afterEach(() => {
    clearSmsRetryQueue();
    setSmsSenderOverride(null);
    mock.timers.reset();
    mock.restoreAll();
  });

  const wait = async (ms: number) => {
    mock.timers.tick(ms);
    await settle();
  };

  it('sends a working message once and queues nothing', async () => {
    assert.equal(await sendSmsOrRetry(message('a'), 'r1'), true);
    assert.equal(getQueuedSmsCount(), 0);
    await wait(60 * 60_000);
    assert.deepEqual(tried, ['a']);
  });

  it('tries a failed message again and stops once it is sent', async () => {
    failures = 2;
    assert.equal(await sendSmsOrRetry(message('a'), 'r1'), false);
    assert.equal(getQueuedSmsCount(), 1);
    await wait(SMS_RETRY_DELAYS_MS[0]! - 1);
    assert.equal(tried.length, 1);
    await wait(1);
    assert.equal(tried.length, 2);
    await wait(SMS_RETRY_DELAYS_MS[1]!);
    assert.equal(tried.length, 3);
    assert.equal(getQueuedSmsCount(), 0);
    await wait(60 * 60_000);
    assert.equal(tried.length, 3);
  });

  it('gives up after the last retry and never logs the phone number', async () => {
    failures = 100;
    await sendSmsOrRetry(message('a'), 'r1');
    for (const delay of SMS_RETRY_DELAYS_MS) await wait(delay);
    assert.equal(tried.length, 1 + SMS_RETRY_DELAYS_MS.length);
    assert.equal(getQueuedSmsCount(), 0);
    await wait(60 * 60_000);
    assert.equal(tried.length, 1 + SMS_RETRY_DELAYS_MS.length);
    assert.equal(JSON.stringify(logs).includes('911000000'), false);
    assert.ok(JSON.stringify(logs).includes('Gave up'));
  });

  it('never sends old news after a newer message about the same booking', async () => {
    failures = 1;
    await sendSmsOrRetry(message('delayed 30'), 'r1');
    assert.equal(await sendSmsOrRetry(message('cancelled'), 'r1'), true);
    await wait(60 * 60_000);
    assert.deepEqual(tried, ['delayed 30', 'cancelled']);
  });

  it('keeps messages about different bookings apart', async () => {
    failures = 2;
    await sendSmsOrRetry(message('a'), 'r1');
    await sendSmsOrRetry(message('b'), 'r2');
    assert.equal(getQueuedSmsCount(), 2);
    await wait(SMS_RETRY_DELAYS_MS[0]!);
    assert.deepEqual(tried, ['a', 'b', 'a', 'b']);
    assert.equal(getQueuedSmsCount(), 0);
  });
});
