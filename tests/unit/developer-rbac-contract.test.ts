import './testEnv.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { getMobileMoneyGatewayHealth } from '../../src/adapters/mobileMoney.adapter.js';
import { getUssdSmsGatewayHealth } from '../../src/adapters/ussdSms.adapter.js';
import { createApp } from '../../src/app.js';
import {
  ALL_SAFAR_ROLES,
  blockDeveloperOperationalWrite,
} from '../../src/middlewares/rbac.middleware.js';
import { createRateLimiter } from '../../src/middlewares/rateLimit.middleware.js';
import { signAccessToken, type UserRole } from '../../src/utils/jwt.js';
import {
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from '../integration/helpers/driverTestContext.js';

let server: Server;
let fixtures: DriverTestFixtures;
let baseUrl = '';

async function requestJson(
  urlPath: string,
  options: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: any }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const body = await res.json();
  return { status: res.status, headers: res.headers, body };
}

/** These accounts are looked up on every request, so their tokens need real accounts. */
function subjectFor(role: UserRole): string {
  if (role === 'DRIVER') return fixtures.driverId;
  if (role === 'PASSENGER') return fixtures.passengerId;
  if (role === 'STATION_OPERATOR') return fixtures.operatorId;
  if (role === 'STATION_MANAGER') return fixtures.stnMgrId;
  if (role === 'REGIONAL_MANAGER') return fixtures.regMgrId;
  if (role === 'FEDERAL_MANAGER') return fixtures.fedMgrId;
  return '11111111-1111-4111-8111-111111111111';
}

function makeToken(role: UserRole): string {
  return signAccessToken({
    sub: subjectFor(role),
    role,
    phone: '+251900000001',
    preferredLang: 'EN',
    name: `Test ${role}`,
  });
}

describe('Developer APIs, 7-role RBAC, Rate Limiting, Gateways & Contract Verification (API-110)', () => {
  before(async () => {
    fixtures = await createDriverTestFixtures();
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await cleanupDriverTestFixtures(fixtures);
    await closeTestServer(fixtures.server);
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('verifies contract.json includes all 7 role tables and AuditLog', () => {
    const contractPath = path.resolve(
      process.cwd(),
      'src/generated/prisma/contract.json',
    );
    const raw = JSON.parse(fs.readFileSync(contractPath, 'utf8')) as {
      roots?: Record<string, { model: string; namespace: string }>;
    };
    const modelNames = Object.keys(raw.roots ?? {});
    for (const required of [
      'Passenger',
      'Driver',
      'StationOperator',
      'StationManager',
      'RegionalManager',
      'FederalManager',
      'Developer',
      'AuditLog',
    ]) {
      assert.ok(
        modelNames.includes(required),
        `Expected contract.json to include model ${required}`,
      );
    }
  });

  it('rejects unauthenticated requests to /api/developers/* and /api/audit', async () => {
    const devRes = await requestJson('/api/developers/config');
    assert.equal(devRes.status, 401);
    assert.equal(devRes.body.error.code, 'AUTH_TOKEN_MISSING');

    const auditRes = await requestJson('/api/audit');
    assert.equal(auditRes.status, 401);
    assert.equal(auditRes.body.error.code, 'AUTH_TOKEN_MISSING');
  });

  it('enforces 7-role RBAC across /api/developers/* and /api/audit', async () => {
    assert.equal(ALL_SAFAR_ROLES.length, 7);

    for (const role of ALL_SAFAR_ROLES) {
      if (role === 'DEVELOPER') continue;
      const token = makeToken(role);
      const res = await requestJson('/api/developers/config', {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 403, `Expected 403 for role ${role} on /api/developers/config`);
      assert.equal(res.body.error.code, 'ROLE_FORBIDDEN');
    }

    const devToken = makeToken('DEVELOPER');
    const devConfigRes = await requestJson('/api/developers/config', {
      headers: { authorization: `Bearer ${devToken}` },
    });
    assert.equal(devConfigRes.status, 200);
    assert.equal(devConfigRes.body.success, true);
    assert.equal(devConfigRes.body.data.seatLockTtlMinutes, 10);
    assert.equal(devConfigRes.body.data.ussdShortcode, '*842#');
    assert.equal(devConfigRes.body.data.readOnlyOperationalAccess, true);

    for (const role of ALL_SAFAR_ROLES) {
      if (role === 'DEVELOPER' || role === 'FEDERAL_MANAGER') continue;
      const token = makeToken(role);
      const res = await requestJson('/api/audit', {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 403, `Expected 403 for role ${role} on /api/audit`);
    }
  });

  it('validates developer config and account provisioning payloads with Zod', async () => {
    const devToken = makeToken('DEVELOPER');

    const badConfig = await requestJson('/api/developers/config', {
      method: 'PATCH',
      headers: { authorization: `Bearer ${devToken}` },
      body: JSON.stringify({ seatLockTtlMinutes: 999 }),
    });
    assert.equal(badConfig.status, 400);
    assert.equal(badConfig.body.error.code, 'VALIDATION_ERROR');

    const badProvision = await requestJson('/api/developers/accounts', {
      method: 'POST',
      headers: { authorization: `Bearer ${devToken}` },
      body: JSON.stringify({
        name: 'Test Regional',
        email: 'regional@safar.gov.et',
        phone: '+251911223344',
        password: 'StrongPassword123',
        role: 'RegionalManager',
      }),
    });
    assert.equal(badProvision.status, 400);
    assert.equal(badProvision.body.error.code, 'VALIDATION_ERROR');
  });

  it('blocks Developer operational writes via blockDeveloperOperationalWrite', () => {
    let passedError: unknown = null;
    blockDeveloperOperationalWrite(
      {
        method: 'POST',
        user: {
          id: 'dev-1',
          role: 'DEVELOPER',
          phone: '+251900000001',
          preferredLang: 'EN',
          name: 'Lemi',
        },
      } as any,
      {} as any,
      (err?: unknown) => {
        passedError = err ?? null;
      },
    );
    assert.ok(passedError instanceof Error);
    assert.equal((passedError as any).statusCode, 403);
    assert.equal((passedError as any).code, 'DEVELOPER_READ_ONLY');
  });

  it('enforces 429 rate limiting and exposes RateLimit headers', async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: 'test-unit' });
    const runOnce = () =>
      new Promise<{ err: unknown; headers: Record<string, string> }>((resolve) => {
        const headers: Record<string, string> = {};
        limiter(
          {
            ip: '127.0.0.99',
            headers: { 'x-test-rate-limit': '1' },
            socket: { remoteAddress: '127.0.0.99' },
          } as any,
          {
            setHeader: (k: string, v: string) => {
              headers[k] = v;
            },
          } as any,
          (err?: unknown) => {
            resolve({ err: err ?? null, headers });
          },
        );
      });

    const r1 = await runOnce();
    assert.equal(r1.err, null);
    assert.equal(r1.headers['RateLimit-Remaining'], '1');

    const r2 = await runOnce();
    assert.equal(r2.err, null);
    assert.equal(r2.headers['RateLimit-Remaining'], '0');

    const r3 = await runOnce();
    assert.ok(r3.err instanceof Error);
    assert.equal((r3.err as any).statusCode, 429);
    assert.equal((r3.err as any).code, 'RATE_LIMIT_EXCEEDED');
  });

  it('reports healthy and simulated timeout states for Mobile Money and USSD/SMS gateways', async () => {
    const healthyMm = await getMobileMoneyGatewayHealth();
    assert.equal(healthyMm.length, 2);
    assert.ok(healthyMm.every((g) => g.status === 'Healthy'));

    const timedOutMm = await getMobileMoneyGatewayHealth({
      timeoutMs: 3000,
      simulateTimeout: true,
    });
    assert.equal(timedOutMm.length, 2);
    assert.ok(timedOutMm.every((g) => g.status === 'Degraded' && g.latencyMs === 3000));

    const ussd = await getUssdSmsGatewayHealth();
    assert.equal(ussd.shortcode, '*842#');
    assert.deepEqual(ussd.supportedLanguages, ['EN', 'AM', 'AO']);
    assert.equal(ussd.status, 'Healthy');
  });
});
