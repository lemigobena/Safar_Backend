import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

const PIN = '123456';
const NEW_PIN = '730915';
const WRONG_PIN = '999999';

describe('Driver changes their own PIN', () => {
  let fx: DriverTestFixtures;
  let token = '';

  before(async () => {
    fx = await createDriverTestFixtures();
    token = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: 'Driver',
    });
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
      passwordHash: await bcrypt.hash(PIN, 4),
      failedAttempts: 0,
      lockedUntil: null,
      isActive: true,
      updatedAt: new Date(),
    });
  });

  const change = (currentPin: string, newPin: string, as: string | undefined = token) =>
    apiRequest(fx.baseUrl, 'POST', '/api/auth/driver/change-pin', {
      ...(as ? { token: as } : {}),
      body: { currentPin, newPin },
    });
  const signIn = async (password: string) =>
    (
      await apiRequest(fx.baseUrl, 'POST', '/api/auth/driver/login', {
        body: { phone: fx.driverPhone, password },
      })
    ).status;
  const actions = async () =>
    (await db.orm.public.AuditLog.where({ entityId: fx.driverId }).all()).map((r) => r.action);

  it('replaces the PIN, records it, and never stores either PIN', async () => {
    assert.equal((await change(PIN, NEW_PIN)).status, 200);
    const rows = await db.orm.public.AuditLog.where({ entityId: fx.driverId }).all();
    assert.deepEqual(rows.map((r) => r.action), ['DRIVER_PIN_CHANGED']);
    const text = JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    assert.ok(!text.includes(`"${PIN}"`) && !text.includes(NEW_PIN) && !text.includes('$2'));
    assert.equal(await signIn(PIN), 401);
    assert.equal(await signIn(NEW_PIN), 200);
  });

  it('keeps the old PIN when the current PIN is wrong, without ending the session', async () => {
    const res = await change(WRONG_PIN, NEW_PIN);
    assert.equal(res.status, 400);
    assert.equal(res.body.error?.code, 'WRONG_CURRENT_PIN');
    assert.deepEqual(await actions(), ['DRIVER_PIN_CHANGE_FAILED']);
    assert.equal(await signIn(PIN), 200);
  });

  it('locks the account after too many wrong current PINs, also for sign-in', async () => {
    for (let i = 1; i < env.AUTH_MAX_FAILED_ATTEMPTS; i += 1) {
      assert.equal((await change(WRONG_PIN, NEW_PIN)).status, 400);
    }
    assert.equal((await change(WRONG_PIN, NEW_PIN)).body.error?.code, 'ACCOUNT_LOCKED');
    assert.equal((await change(PIN, NEW_PIN)).body.error?.code, 'ACCOUNT_LOCKED');
    assert.equal(await signIn(PIN), 403);
    assert.ok((await actions()).includes('DRIVER_PIN_CHANGE_LOCKED'));
  });

  it('refuses the same PIN and anything that is not 6 digits', async () => {
    assert.equal((await change(PIN, PIN)).body.error?.code, 'PIN_UNCHANGED');
    for (const bad of ['12345', '1234567', '12a456', '', ' 123456']) {
      assert.equal((await change(PIN, bad)).body.error?.code, 'VALIDATION_ERROR', bad);
    }
    assert.equal(await signIn(PIN), 200);
  });

  it('is only for a signed-in driver', async () => {
    assert.equal((await change(PIN, NEW_PIN, '')).status, 401);
    const passenger = signAccessToken({
      sub: fx.passengerId,
      role: 'PASSENGER',
      phone: fx.passengerPhone,
      preferredLang: 'EN',
      name: 'Pax',
    });
    assert.equal((await change(PIN, NEW_PIN, passenger)).status, 403);
    assert.equal(await signIn(PIN), 200);
  });
});
