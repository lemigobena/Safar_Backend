process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  clearRecentSimulatedSms,
  getRecentSimulatedSms,
} from '../../src/adapters/ussdSms.adapter.js';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

const GATEWAY_ROUTES = ['/api/ussd', '/api/ussd/session', '/api/ussd/842'] as const;

const currentDir = dirname(fileURLToPath(import.meta.url));
const appModuleUrl = pathToFileURL(resolve(currentDir, '../../src/app.ts')).href;
const dbModuleUrl = pathToFileURL(resolve(currentDir, '../../src/config/db.ts')).href;
const require = createRequire(import.meta.url);
const tsxLoaderUrl = pathToFileURL(require.resolve('tsx')).href;
const emptyDir = mkdtempSync(resolve(tmpdir(), 'safar-ussd-disabled-'));

const disabledGatewayScript = `
import { app } from ${JSON.stringify(appModuleUrl)};
import { db } from ${JSON.stringify(dbModuleUrl)};

const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const addr = server.address();
const baseUrl = 'http://127.0.0.1:' + addr.port;
const routes = ${JSON.stringify(GATEWAY_ROUTES)};
const results = [];

try {
  for (const route of routes) {
    const res = await fetch(baseUrl + route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-USSD-Gateway-Secret': 'any-value-even-when-disabled',
      },
      body: JSON.stringify({}),
    });
    results.push({ route, status: res.status, body: await res.json() });
  }
  process.stdout.write(JSON.stringify(results));
} finally {
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await db.close();
}
`;

function buildDisabledGatewayEnv(ussdGatewaySecret: string | undefined): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      upper === 'USSD_GATEWAY_SECRET' ||
      upper === 'NODE_OPTIONS' ||
      upper.startsWith('DOTENV_')
    ) {
      continue;
    }
    childEnv[key] = value;
  }

  childEnv.NODE_ENV = 'test';
  childEnv.DATABASE_URL =
    process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  childEnv.JWT_SECRET = process.env.JWT_SECRET ?? randomBytes(32).toString('hex');
  childEnv.QR_SIGNING_SECRET =
    process.env.QR_SIGNING_SECRET ?? randomBytes(32).toString('hex');

  if (ussdGatewaySecret !== undefined) {
    childEnv.USSD_GATEWAY_SECRET = ussdGatewaySecret;
  }

  return childEnv;
}

function sameLengthWrongSecret(secret: string): string {
  const flippedFirst = secret.charAt(0) === 'a' ? 'b' : 'a';
  return `${flippedFirst}${secret.slice(1)}`;
}

async function countDriverTrips(driverId: string): Promise<number> {
  return (await db.orm.public.Trip.where({ driverId }).all()).length;
}

let fx: DriverTestFixtures | undefined;
let gatewaySecret = '';
let driverToken = '';
let stalePhoneDriverToken = '';
let passengerToken = '';

describe('USSD gateway authentication and driver simulator access control', () => {
  before(async () => {
    clearRecentSimulatedSms();
    assert.ok(env.USSD_GATEWAY_SECRET, 'USSD_GATEWAY_SECRET must be set for tests');
    gatewaySecret = env.USSD_GATEWAY_SECRET;

    fx = await createDriverTestFixtures();
    driverToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: `Fita-${fx.tag}`,
    });
    stalePhoneDriverToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.expiredDriverPhone,
      preferredLang: 'EN',
      name: `Fita-${fx.tag}`,
    });
    passengerToken = signAccessToken({
      sub: fx.passengerId,
      role: 'PASSENGER',
      phone: fx.passengerPhone,
      preferredLang: 'AM',
      name: `Pax-${fx.tag}`,
    });
  });

  after(async () => {
    if (fx) {
      await closeTestServer(fx.server);
      await cleanupDriverTestFixtures(fx);
    }
    await db.close();
    rmSync(emptyDir, { recursive: true, force: true });
  });

  for (const route of GATEWAY_ROUTES) {
    it(`rejects missing or wrong gateway secret on ${route} before validation without creating a trip`, async () => {
      assert.ok(fx);
      const beforeCount = await countDriverTrips(fx.driverId);

      // Missing header with valid trip-announcing payload
      const missingRes = await apiRequest(fx.baseUrl, 'POST', route, {
        body: {
          sessionId: `ussd-missing-${fx.tag}`,
          phoneNumber: fx.driverPhone,
          text: '2*1*2*0800*1*1',
          serviceCode: '*842*4#',
        },
      });
      assert.equal(missingRes.status, 401);
      assert.equal(missingRes.body.success, false);
      assert.equal(missingRes.body.error?.code, 'USSD_GATEWAY_UNAUTHORIZED');

      // Missing header with empty/invalid body still returns 401 (runs before body validation)
      const missingInvalidBodyRes = await apiRequest(fx.baseUrl, 'POST', route, {
        body: {},
      });
      assert.equal(missingInvalidBodyRes.status, 401);
      assert.equal(missingInvalidBodyRes.body.success, false);
      assert.equal(missingInvalidBodyRes.body.error?.code, 'USSD_GATEWAY_UNAUTHORIZED');

      // Wrong header with different length
      const wrongShortRes = await apiRequest(fx.baseUrl, 'POST', route, {
        headers: { 'X-USSD-Gateway-Secret': 'wrong-secret' },
        body: {
          sessionId: `ussd-wrong-len-${fx.tag}`,
          phoneNumber: fx.driverPhone,
          text: '2*1*2*0800*1*1',
          serviceCode: '*842*4#',
        },
      });
      assert.equal(wrongShortRes.status, 401);
      assert.equal(wrongShortRes.body.success, false);
      assert.equal(wrongShortRes.body.error?.code, 'USSD_GATEWAY_UNAUTHORIZED');

      // Wrong header with same length
      const wrongSameLenRes = await apiRequest(fx.baseUrl, 'POST', route, {
        headers: { 'X-USSD-Gateway-Secret': sameLengthWrongSecret(gatewaySecret) },
        body: {
          sessionId: `ussd-wrong-same-${fx.tag}`,
          phoneNumber: fx.driverPhone,
          text: '2*1*2*0800*1*1',
          serviceCode: '*842*4#',
        },
      });
      assert.equal(wrongSameLenRes.status, 401);
      assert.equal(wrongSameLenRes.body.success, false);
      assert.equal(wrongSameLenRes.body.error?.code, 'USSD_GATEWAY_UNAUTHORIZED');

      assert.equal(await countDriverTrips(fx.driverId), beforeCount);
    });

    it(`accepts correct gateway secret on ${route}`, async () => {
      assert.ok(fx);

      const res = await apiRequest<{ type: string; response: string }>(
        fx.baseUrl,
        'POST',
        route,
        {
          headers: { 'X-USSD-Gateway-Secret': gatewaySecret },
          body: {
            sessionId: `ussd-ok-${fx.tag}`,
            phoneNumber: fx.driverPhone,
            text: '1*4*1*1',
            serviceCode: '*842#',
          },
        },
      );
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.data.type, 'CON');
      assert.ok(res.body.data.response.includes('Demand'));
    });
  }

  it('rejects /api/ussd/simulator without a token and creates no trip', async () => {
    assert.ok(fx);
    const beforeCount = await countDriverTrips(fx.driverId);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/simulator', {
      body: {
        sessionId: `ussd-sim-noauth-${fx.tag}`,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      },
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error?.code, 'AUTH_TOKEN_MISSING');
    assert.equal(await countDriverTrips(fx.driverId), beforeCount);
  });

  it('rejects /api/ussd/simulator for non-driver tokens and creates no trip', async () => {
    assert.ok(fx);
    const beforeCount = await countDriverTrips(fx.driverId);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/simulator', {
      token: passengerToken,
      body: {
        sessionId: `ussd-sim-pax-${fx.tag}`,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      },
    });
    assert.equal(res.status, 403);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error?.code, 'ROLE_FORBIDDEN');
    assert.equal(await countDriverTrips(fx.driverId), beforeCount);
  });

  it('rejects phoneNumber in /api/ussd/simulator body and creates no trip', async () => {
    assert.ok(fx);
    const beforeCount = await countDriverTrips(fx.driverId);

    const res = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/simulator', {
      token: driverToken,
      body: {
        sessionId: `ussd-sim-phone-${fx.tag}`,
        phoneNumber: fx.driverPhone,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      },
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.error?.code, 'VALIDATION_ERROR');
    assert.equal(await countDriverTrips(fx.driverId), beforeCount);
  });

  it('rejects /api/ussd/simulator for missing or deactivated drivers and creates no trip', async () => {
    assert.ok(fx);
    const beforeCount = await countDriverTrips(fx.driverId);

    const missingDriverToken = signAccessToken({
      sub: randomUUID(),
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: 'Missing Driver',
    });
    const missingRes = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/simulator', {
      token: missingDriverToken,
      body: {
        sessionId: `ussd-sim-missing-${fx.tag}`,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      },
    });
    assert.equal(missingRes.status, 401);
    assert.equal(missingRes.body.success, false);
    assert.equal(missingRes.body.error?.code, 'AUTH_TOKEN_INVALID');

    await db.orm.public.Driver.where({ id: fx.driverId }).update({
      isActive: false,
      updatedAt: new Date(),
    });
    try {
      const inactiveRes = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/simulator', {
        token: driverToken,
        body: {
          sessionId: `ussd-sim-inactive-${fx.tag}`,
          text: '2*1*2*0800*1*1',
          serviceCode: '*842*4#',
        },
      });
      assert.equal(inactiveRes.status, 401);
      assert.equal(inactiveRes.body.success, false);
      assert.equal(inactiveRes.body.error?.code, 'ACCOUNT_DISABLED');
    } finally {
      await db.orm.public.Driver.where({ id: fx.driverId }).update({
        isActive: true,
        updatedAt: new Date(),
      });
    }

    assert.equal(await countDriverTrips(fx.driverId), beforeCount);
  });

  it('runs /api/ussd/simulator as the signed-in driver using the phone stored in the database', async () => {
    assert.ok(fx);
    clearRecentSimulatedSms();
    const beforeDriverTrips = await countDriverTrips(fx.driverId);
    const beforeExpiredTrips = await countDriverTrips(fx.expiredDriverId);

    const res = await apiRequest<{
      sessionId: string;
      type: string;
      lang: string;
      response: string;
    }>(fx.baseUrl, 'POST', '/api/ussd/simulator', {
      token: stalePhoneDriverToken,
      body: {
        sessionId: `ussd-sim-ok-${fx.tag}`,
        text: '2*1*2*0800*1*1',
        serviceCode: '*842*4#',
      },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.sessionId, `ussd-sim-ok-${fx.tag}`);
    assert.equal(res.body.data.type, 'END');
    assert.ok(res.body.data.response.includes('Trip announced'));

    assert.equal(await countDriverTrips(fx.driverId), beforeDriverTrips + 1);
    assert.equal(await countDriverTrips(fx.expiredDriverId), beforeExpiredTrips);

    const smsList = getRecentSimulatedSms();
    const lastSms = smsList[smsList.length - 1];
    assert.ok(lastSms);
    assert.equal(lastSms.to, fx.driverPhone);
  });

  it('allows authenticated passengers on /api/ussd/passenger/simulator for *842# only', async () => {
    assert.ok(fx);

    const noAuth = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/passenger/simulator', {
      body: { sessionId: `ussd-pax-noauth-${fx.tag}`, text: '' },
    });
    assert.equal(noAuth.status, 401);

    const driverBlocked = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/passenger/simulator', {
      token: driverToken,
      body: { sessionId: `ussd-pax-drv-${fx.tag}`, text: '' },
    });
    assert.equal(driverBlocked.status, 403);
    assert.equal(driverBlocked.body.error?.code, 'ROLE_FORBIDDEN');

    const phoneRejected = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/passenger/simulator', {
      token: passengerToken,
      body: {
        sessionId: `ussd-pax-phone-${fx.tag}`,
        phoneNumber: fx.passengerPhone,
        text: '',
      },
    });
    assert.equal(phoneRejected.status, 400);
    assert.equal(phoneRejected.body.error?.code, 'VALIDATION_ERROR');

    const shortcutBlocked = await apiRequest(fx.baseUrl, 'POST', '/api/ussd/passenger/simulator', {
      token: passengerToken,
      body: {
        sessionId: `ussd-pax-drv-shortcut-${fx.tag}`,
        text: '',
        serviceCode: '*842*4#',
      },
    });
    assert.equal(shortcutBlocked.status, 403);
    assert.equal(shortcutBlocked.body.error?.code, 'DRIVER_USSD_FORBIDDEN');

    const ok = await apiRequest<{
      sessionId: string;
      type: string;
      response: string;
    }>(fx.baseUrl, 'POST', '/api/ussd/passenger/simulator', {
      token: passengerToken,
      body: {
        sessionId: `ussd-pax-ok-${fx.tag}`,
        text: '1',
        serviceCode: '*842#',
      },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.success, true);
    assert.equal(ok.body.data.type, 'CON');
    assert.ok(ok.body.data.response.includes('Safar'));
  });

  for (const [label, secretValue] of [
    ['unset', undefined],
    ['empty', ''],
  ] as const) {
    it(`returns 503 USSD_GATEWAY_DISABLED on all gateway routes when secret is ${label}`, () => {
      const result = spawnSync(
        process.execPath,
        ['--import', tsxLoaderUrl, '--input-type=module', '-e', disabledGatewayScript],
        {
          cwd: emptyDir,
          env: buildDisabledGatewayEnv(secretValue),
          encoding: 'utf8',
          timeout: 15_000,
        },
      );

      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);

      const responses = JSON.parse(result.stdout) as Array<{
        route: string;
        status: number;
        body: { success: boolean; error?: { code: string; message: string } };
      }>;

      assert.equal(responses.length, GATEWAY_ROUTES.length);
      for (const item of responses) {
        assert.equal(item.status, 503, `Expected 503 on ${item.route}`);
        assert.equal(item.body.success, false);
        assert.equal(item.body.error?.code, 'USSD_GATEWAY_DISABLED');
      }
    });
  }
});
