import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { expireSeatLocks } from '../src/jobs/seatLock.job.js';
import { resetStoreForTests, store } from '../src/store/memoryStore.js';
import { signAuthToken } from '../src/utils/jwt.js';
import {
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './integration/helpers/driverTestContext.js';

process.env['NODE_ENV'] = 'test';

let server: Server;
let baseUrl = '';

const operatorToken = signAuthToken({
  sub: 'op-mercato-01',
  role: 'STATION_OPERATOR',
  name: 'Abebe Tadesse',
  email: 'abebe.op@safar.gov.et',
  stationId: 'stn-mercato-01',
});

let fixtures: DriverTestFixtures;
let driverToken = '';

async function apiRequest(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token) {
    headers['authorization'] = `Bearer ${options.token}`;
  }
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  };
  const response = await fetch(`${baseUrl}${path}`, init);
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, json };
}

before(async () => {
  // Drivers are looked up on every request, so the token needs a real account.
  fixtures = await createDriverTestFixtures();
  driverToken = signAuthToken({
    sub: fixtures.driverId,
    role: 'DRIVER',
    name: 'Dawit Kebede',
    email: 'dawit@safar.gov.et',
  });
  const app = createApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (address && typeof address === 'object') {
    baseUrl = `http://127.0.0.1:${address.port}`;
  }
});

after(async () => {
  await cleanupDriverTestFixtures(fixtures);
  await closeTestServer(fixtures.server);
  server.close();
});

beforeEach(() => {
  resetStoreForTests();
});

describe('Safar_Backend — Station Operator APIs & RBAC', () => {
  it('returns dashboard KPIs for authenticated STATION_OPERATOR (API-111)', async () => {
    const { status, json } = await apiRequest('/api/station-operators/dashboard', {
      token: operatorToken,
    });
    assert.equal(status, 200);
    const data = json['data'] as { kpis: { departuresToday: number; pendingApprovals: number } };
    assert.equal(data.kpis.departuresToday, 5);
    assert.equal(data.kpis.pendingApprovals, 1);
  });

  it('enforces STATION_OPERATOR RBAC on operator-only endpoints (API-120)', async () => {
    const noAuth = await apiRequest('/api/station-operators/dashboard');
    assert.equal(noAuth.status, 401);

    const driverRegister = await apiRequest('/api/drivers', {
      method: 'POST',
      token: driverToken,
      body: {
        name: 'Blocked Self Reg',
        phone: '+251911000111',
        nationalId: 'FAN-9999999',
        licenseNo: 'ET-DL-999999',
        licenseExpiry: '2029-01-01',
        routePermitExpiry: '2029-01-01',
        plateNo: 'AA-3-99999',
        seatCapacity: 45,
      },
    });
    assert.equal(driverRegister.status, 403);

    const driverSettlement = await apiRequest('/api/station-operators/settlements', {
      method: 'POST',
      token: driverToken,
      body: { tripId: 'TRP-2026-082' },
    });
    assert.equal(driverSettlement.status, 403);
  });

  it('filters trips by corridor, plate, and status (API-112)', async () => {
    const { status, json } = await apiRequest('/api/trips?corridor=Hawassa&plate=48210', {
      token: operatorToken,
    });
    assert.equal(status, 200);
    const data = json['data'] as { items: Array<{ id: string }>; total: number };
    assert.equal(data.total, 1);
    assert.equal(data.items[0]?.id, 'TRP-2026-081');
  });

  it('issues APR-2026 approval code and logs audit entry (API-113)', async () => {
    const { status, json } = await apiRequest('/api/approvals', {
      method: 'POST',
      token: operatorToken,
      body: { tripId: 'TRP-2026-083', capabilityPassed: true },
    });
    assert.equal(status, 201);
    const data = json['data'] as { approvalCode: string; decision: string };
    assert.equal(data.decision, 'Approved');
    assert.match(data.approvalCode, /^APR-2026-\d{4}$/);
    assert.ok(store.auditLogs.some((log) => log.action === 'TRIP_APPROVED'));
  });

  it('prevents concurrent double-booking of the same seat with 409 CONFLICT (API-114, API-120)', async () => {
    const [first, second] = await Promise.all([
      apiRequest('/api/reservations', {
        method: 'POST',
        token: operatorToken,
        body: {
          tripId: 'TRP-2026-081',
          seats: ['03A'],
          walkInName: 'Mekdes Alemu',
          walkInPhone: '+251911842310',
        },
      }),
      apiRequest('/api/reservations', {
        method: 'POST',
        token: operatorToken,
        body: {
          tripId: 'TRP-2026-081',
          seats: ['03A'],
          walkInName: 'Another Passenger',
          walkInPhone: '+251911842399',
        },
      }),
    ]);

    const statuses = [first.status, second.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
  });

  it('expires stale seat locks via seatLock.job.ts and blocks checkout (API-115, API-120)', async () => {
    const hold = await apiRequest('/api/reservations', {
      method: 'POST',
      token: operatorToken,
      body: {
        tripId: 'TRP-2026-081',
        seats: ['03B'],
        walkInName: 'Abeba T.',
        walkInPhone: '+251911223344',
      },
    });
    assert.equal(hold.status, 201);
    const holdData = hold.json['data'] as { reservations: Array<{ id: string }> };
    const reservationId = holdData.reservations[0]!.id;

    // Advance clock past 10-minute TTL
    const expiredCount = expireSeatLocks(Date.now() + 11 * 60 * 1000);
    assert.equal(expiredCount, 1);

    const checkout = await apiRequest('/api/reservations/checkout', {
      method: 'POST',
      token: operatorToken,
      body: { reservationIds: [reservationId], method: 'OperatorCash' },
    });
    assert.equal(checkout.status, 409);
  });

  it('completes cash checkout and daily settlement with audit logs (API-115, API-117)', async () => {
    const hold = await apiRequest('/api/reservations', {
      method: 'POST',
      token: operatorToken,
      body: {
        tripId: 'TRP-2026-081',
        seats: ['03C', '03D'],
        walkInName: 'Mekdes Alemu',
        walkInPhone: '+251911842310',
      },
    });
    assert.equal(hold.status, 201);
    const ids = (hold.json['data'] as { reservations: Array<{ id: string }> }).reservations.map(
      (r) => r.id
    );

    const checkout = await apiRequest('/api/reservations/checkout', {
      method: 'POST',
      token: operatorToken,
      body: { reservationIds: ids, method: 'OperatorCash' },
    });
    assert.equal(checkout.status, 200);
    assert.equal((checkout.json['data'] as { totalAmountEtb: number }).totalAmountEtb, 1300);

    const settle = await apiRequest('/api/station-operators/settlements', {
      method: 'POST',
      token: operatorToken,
      body: { tripId: 'TRP-2026-082', method: 'Cash at Mercato Counter 01' },
    });
    assert.equal(settle.status, 201);
    assert.match((settle.json['data'] as { voucherNo: string }).voucherNo, /^STL-2026-\d{4}$/);
    assert.ok(store.auditLogs.some((log) => log.action === 'SETTLEMENT_COMPLETED'));
  });

  it('looks up driver by NID and registers new driver as operator (API-116)', async () => {
    const lookup = await apiRequest('/api/drivers/nid/FAN-89241033', { token: operatorToken });
    assert.equal(lookup.status, 200);
    assert.equal((lookup.json['data'] as { name: string }).name, 'Dawit Kebede');

    const created = await apiRequest('/api/drivers', {
      method: 'POST',
      token: operatorToken,
      body: {
        name: 'Kassa Hailu',
        phone: '+251944556677',
        nationalId: 'FAN-77889900',
        licenseNo: 'ET-DL-554433',
        licenseExpiry: '2028-09-01',
        routePermitExpiry: '2028-06-01',
        plateNo: 'AA-3-55443',
        seatCapacity: 45,
      },
    });
    assert.equal(created.status, 201);
    assert.ok(store.auditLogs.some((log) => log.action === 'DRIVER_REGISTERED_BY_OPERATOR'));
  });
});
