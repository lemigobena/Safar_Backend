import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

const PIN = '123456';
const WRONG_PIN = '999999';

describe('Driver sign-in audit trail', () => {
  let fx: DriverTestFixtures;

  before(async () => {
    fx = await createDriverTestFixtures();
  });

  after(async () => {
    await cleanupDriverTestFixtures(fx);
    await new Promise<void>((resolve, reject) => {
      fx.server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  beforeEach(async () => {
    resetLoginRateLimit();
    await db.orm.public.AuditLog.where({ entityId: fx.driverId }).deleteAll();
    await db.orm.public.Driver.where({ id: fx.driverId }).update({
      failedAttempts: 0,
      lockedUntil: null,
      isActive: true,
      updatedAt: new Date(),
    });
  });

  const signIn = (password: string, phone = fx.driverPhone) =>
    apiRequest(fx.baseUrl, 'POST', '/api/auth/driver/login', {
      body: { phone, password, channel: 'Mobile' },
    });

  const entries = async () => {
    const rows = await db.orm.public.AuditLog.where({ entityId: fx.driverId }).all();
    return [...rows].sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
  };

  it('records a successful sign-in with who, when and how', async () => {
    assert.equal((await signIn(PIN)).status, 200);
    const rows = await entries();
    assert.deepEqual(rows.map((r) => r.action), ['DRIVER_LOGGED_IN']);
    assert.equal(rows[0]?.actorId, fx.driverId);
    assert.equal(rows[0]?.actorRole, 'DRIVER');
    assert.equal(rows[0]?.channel, 'Mobile');
    assert.ok(rows[0]?.createdAt);
  });

  it('records every wrong PIN, the lockout, and attempts while locked', async () => {
    const max = env.AUTH_MAX_FAILED_ATTEMPTS;
    for (let i = 0; i < max; i += 1) await signIn(WRONG_PIN);
    assert.equal((await signIn(PIN)).body.error?.code, 'ACCOUNT_LOCKED');

    const rows = await entries();
    assert.deepEqual(rows.map((r) => r.action), [
      ...Array.from({ length: max - 1 }, () => 'DRIVER_LOGIN_FAILED'),
      'DRIVER_LOGIN_LOCKED',
      'DRIVER_LOGIN_BLOCKED',
    ]);
    assert.deepEqual(rows.at(-1)?.newValue, { reason: 'ACCOUNT_LOCKED' });
  });

  it('records a correct PIN on a deactivated account', async () => {
    await db.orm.public.Driver.where({ id: fx.driverId }).update({
      isActive: false,
      updatedAt: new Date(),
    });
    assert.equal((await signIn(PIN)).body.error?.code, 'ACCOUNT_DISABLED');
    const rows = await entries();
    assert.deepEqual(rows.map((r) => r.action), ['DRIVER_LOGIN_BLOCKED']);
    assert.deepEqual(rows[0]?.newValue, { reason: 'ACCOUNT_DISABLED' });
  });

  it('never stores the PIN or its hash', async () => {
    await signIn(WRONG_PIN);
    await signIn(PIN);
    const text = JSON.stringify(await entries(), (_k, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    assert.ok(!text.includes(WRONG_PIN));
    assert.ok(!text.includes(`"${PIN}"`));
    assert.ok(!text.includes('$2'));
    assert.ok(!text.toLowerCase().includes('password'));
  });
});
