import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../src/app.js';
import { resetStoreForTests, store } from '../src/store/memoryStore.js';
import { signAuthToken } from '../src/utils/jwt.js';

process.env['NODE_ENV'] = 'test';

let server: Server;
let baseUrl = '';

const mercatoManagerToken = signAuthToken({
  sub: 'sm-mercato-01',
  role: 'STATION_MANAGER',
  name: 'Mekdes Hailu',
  email: 'mekdes.sm@safar.gov.et',
  stationId: 'stn-mercato-01',
});

const adamaManagerToken = signAuthToken({
  sub: 'sm-adama-01',
  role: 'STATION_MANAGER',
  name: 'Girma Tadesse',
  email: 'girma.sm@safar.gov.et',
  stationId: 'stn-adama-01',
});

const operatorToken = signAuthToken({
  sub: 'op-mercato-01',
  role: 'STATION_OPERATOR',
  name: 'Abebe Tadesse',
  email: 'abebe.op@safar.gov.et',
  stationId: 'stn-mercato-01',
});

const noStationManagerToken = signAuthToken({
  sub: 'sm-unscoped',
  role: 'STATION_MANAGER',
  name: 'Unscoped Manager',
  email: 'unscoped@safar.gov.et',
});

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
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/csv')) {
    return { status: response.status, text: await response.text(), headers: response.headers };
  }
  const json = (await response.json()) as Record<string, unknown>;
  return { status: response.status, json, headers: response.headers };
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (address && typeof address === 'object') {
    baseUrl = `http://127.0.0.1:${address.port}`;
  }
});

after(() => {
  server.close();
});

beforeEach(() => {
  resetStoreForTests();
});

describe('Safar_Backend — Station Manager APIs, RBAC Isolation & Audit Logs', () => {
  it('logs in STATION_MANAGER and blocks suspended operator login', async () => {
    const smLogin = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'mekdes.sm@safar.gov.et', password: 'safar-manager-2026' },
    });
    assert.equal(smLogin.status, 200);
    const data = smLogin.json?.['data'] as { token: string; user: { role: string; stationId: string } };
    assert.ok(data.token);
    assert.equal(data.user.role, 'STATION_MANAGER');
    assert.equal(data.user.stationId, 'stn-mercato-01');

    const suspendedOp = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'dawit.op@safar.gov.et', password: 'safar-dispatch-2026' },
    });
    assert.equal(suspendedOp.status, 403);
  });

  it('returns station-scoped KPIs & open flags for overview (API-121)', async () => {
    const { status, json } = await apiRequest('/api/station-managers/overview', {
      token: mercatoManagerToken,
    });
    assert.equal(status, 200);
    const data = json?.['data'] as {
      stationId: string;
      kpis: {
        departuresToday: number;
        openFlaggedTrips: number;
        operators: { total: number; active: number; suspended: number };
        vehicles: { total: number; passed: number; pending: number; suspended: number };
      };
      flaggedTrips: Array<{ tripId: string }>;
    };
    assert.equal(data.stationId, 'stn-mercato-01');
    assert.equal(data.kpis.openFlaggedTrips, 1);
    assert.deepEqual(data.kpis.operators, { total: 3, active: 2, suspended: 1 });
    assert.deepEqual(data.kpis.vehicles, { total: 3, passed: 1, pending: 1, suspended: 1 });
    // Must not leak Adama's flagged trip
    assert.deepEqual(
      data.flaggedTrips.map((f) => f.tripId),
      ['TRP-2026-084']
    );
  });

  it('manages operators CRUD, duplicate guard, suspend/reactivate, and audit logs (API-122, API-126)', async () => {
    const listRes = await apiRequest('/api/station-managers/operators?status=active', {
      token: mercatoManagerToken,
    });
    assert.equal(listRes.status, 200);
    assert.equal((listRes.json?.['data'] as { total: number }).total, 2);

    const dupRes = await apiRequest('/api/station-managers/operators', {
      method: 'POST',
      token: mercatoManagerToken,
      body: { name: 'Dup User', email: 'abebe.op@safar.gov.et', phone: '+251911223344' },
    });
    assert.equal(dupRes.status, 409);

    const createRes = await apiRequest('/api/station-managers/operators', {
      method: 'POST',
      token: mercatoManagerToken,
      body: { name: 'Selamawit Girma', email: 'selam.op@safar.gov.et', phone: '+251944556677' },
    });
    assert.equal(createRes.status, 201);
    const createdId = (createRes.json?.['data'] as { id: string }).id;

    const suspendRes = await apiRequest(`/api/station-managers/operators/${createdId}`, {
      method: 'PATCH',
      token: mercatoManagerToken,
      body: { isActive: false, suspendedReason: 'Pending shift audit' },
    });
    assert.equal(suspendRes.status, 200);
    assert.equal((suspendRes.json?.['data'] as { isActive: boolean }).isActive, false);

    const reactivateRes = await apiRequest(`/api/station-managers/operators/${createdId}`, {
      method: 'PATCH',
      token: mercatoManagerToken,
      body: { isActive: true },
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal((reactivateRes.json?.['data'] as { isActive: boolean }).isActive, true);

    const auditActions = store.auditLogs.map((l) => l.action);
    assert.ok(auditActions.includes('OPERATOR_CREATED'));
    assert.ok(auditActions.includes('OPERATOR_SUSPENDED'));
    assert.ok(auditActions.includes('OPERATOR_REACTIVATED'));
    assert.ok(store.auditLogs.every((l) => Object.isFrozen(l)));
  });

  it('lists vehicles and updates capability status with suspension reason validation (API-123)', async () => {
    const listRes = await apiRequest('/api/vehicles?status=pending', {
      token: mercatoManagerToken,
    });
    assert.equal(listRes.status, 200);
    const listData = listRes.json?.['data'] as { items: Array<{ id: string }>; total: number };
    assert.equal(listData.total, 1);
    assert.equal(listData.items[0]?.id, 'veh-2');

    const badSuspend = await apiRequest('/api/vehicles/veh-2/capability', {
      method: 'PATCH',
      token: mercatoManagerToken,
      body: { capabilityStatus: 'suspended' },
    });
    assert.equal(badSuspend.status, 400);

    const passRes = await apiRequest('/api/vehicles/veh-2/capability', {
      method: 'PATCH',
      token: mercatoManagerToken,
      body: { capabilityStatus: 'passed', notes: 'Brake inspection passed' },
    });
    assert.equal(passRes.status, 200);
    assert.equal(
      (passRes.json?.['data'] as { capabilityStatus: string }).capabilityStatus,
      'passed'
    );
    assert.ok(store.auditLogs.some((l) => l.action === 'VEHICLE_CAPABILITY_UPDATED'));
  });

  it('corrects flagged departure and blocks duplicate correction with 409 CONFLICT (API-124, API-129)', async () => {
    const listRes = await apiRequest('/api/approvals/flagged?status=open', {
      token: mercatoManagerToken,
    });
    assert.equal(listRes.status, 200);
    assert.equal((listRes.json?.['data'] as { total: number }).total, 1);

    const tooShort = await apiRequest('/api/approvals/TRP-2026-084/correct', {
      method: 'POST',
      token: mercatoManagerToken,
      body: { outcome: 'resolved', reasonCode: 'operator_missed', note: 'short' },
    });
    assert.equal(tooShort.status, 400);

    const resolved = await apiRequest('/api/approvals/TRP-2026-084/correct', {
      method: 'POST',
      token: mercatoManagerToken,
      body: {
        outcome: 'escalated',
        reasonCode: 'unauthorized',
        note: 'Driver left despite expired license; escalated to Regional Manager.',
      },
    });
    assert.equal(resolved.status, 201);
    assert.equal((resolved.json?.['data'] as { outcome: string }).outcome, 'escalated');

    const duplicate = await apiRequest('/api/approvals/TRP-2026-084/correct', {
      method: 'POST',
      token: mercatoManagerToken,
      body: {
        outcome: 'resolved',
        reasonCode: 'other',
        note: 'Trying to overwrite the already-escalated audit record.',
      },
    });
    assert.equal(duplicate.status, 409);
    assert.equal(
      (duplicate.json?.['error'] as { code: string }).code,
      'FLAG_ALREADY_CORRECTED'
    );
    assert.ok(store.auditLogs.some((l) => l.action === 'FLAG_ESCALATED'));
  });

  it('serves station report JSON, rejects invalid date ranges, and exports CSV (API-125)', async () => {
    const jsonRes = await apiRequest('/api/reports/station?from=2026-12-20&to=2026-12-26', {
      token: mercatoManagerToken,
    });
    assert.equal(jsonRes.status, 200);
    const data = jsonRes.json?.['data'] as {
      totals: { days: number; departures: number; revenueEtb: number };
      rows: unknown[];
    };
    assert.equal(data.totals.days, 7);
    assert.equal(data.totals.departures, 165);
    assert.equal(data.totals.revenueEtb, 1265400);
    assert.equal(data.rows.length, 7);

    const badRange = await apiRequest('/api/reports/station?from=2026-12-26&to=2026-12-20', {
      token: mercatoManagerToken,
    });
    assert.equal(badRange.status, 400);

    const csvRes = await apiRequest(
      '/api/reports/station?from=2026-12-20&to=2026-12-26&format=csv',
      { token: mercatoManagerToken }
    );
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-disposition') ?? '', /\.csv/);
    assert.ok((csvRes.text ?? '').startsWith('Date,Departures,Seats Sold,Capacity'));
    assert.equal((csvRes.text ?? '').trim().split('\n').length, 8);
  });

  it('enforces strict station-scoped RBAC isolation across stations and roles (API-126, API-129)', async () => {
    // Non-manager role rejected
    const opOverview = await apiRequest('/api/station-managers/overview', { token: operatorToken });
    assert.equal(opOverview.status, 403);

    // Manager without stationId rejected
    const unscoped = await apiRequest('/api/station-managers/overview', {
      token: noStationManagerToken,
    });
    assert.equal(unscoped.status, 403);

    // Querying another station's data rejected
    const crossQuery = await apiRequest('/api/station-managers/overview?stationId=stn-adama-01', {
      token: mercatoManagerToken,
    });
    assert.equal(crossQuery.status, 403);

    // Mutating another station's operator rejected
    const crossOp = await apiRequest('/api/station-managers/operators/op-adama-01', {
      method: 'PATCH',
      token: mercatoManagerToken,
      body: { isActive: false },
    });
    assert.equal(crossOp.status, 403);

    // Mutating another station's vehicle capability rejected
    const crossVeh = await apiRequest('/api/vehicles/veh-adama-1/capability', {
      method: 'PATCH',
      token: mercatoManagerToken,
      body: { capabilityStatus: 'pending' },
    });
    assert.equal(crossVeh.status, 403);

    // Correcting another station's flagged trip rejected
    const crossFlag = await apiRequest('/api/approvals/TRP-2026-901/correct', {
      method: 'POST',
      token: mercatoManagerToken,
      body: {
        outcome: 'resolved',
        reasonCode: 'sync_delay',
        note: 'Attempting unauthorized cross-station correction.',
      },
    });
    assert.equal(crossFlag.status, 403);

    // Adama manager CAN access Adama's own flagged trip
    const adamaFlags = await apiRequest('/api/approvals/flagged', { token: adamaManagerToken });
    assert.equal(adamaFlags.status, 200);
    assert.deepEqual(
      (adamaFlags.json?.['data'] as { items: Array<{ tripId: string }> }).items.map((i) => i.tripId),
      ['TRP-2026-901']
    );

    // Station Manager audit-logs endpoint only returns own station's entries
    await apiRequest('/api/approvals/TRP-2026-901/correct', {
      method: 'POST',
      token: adamaManagerToken,
      body: {
        outcome: 'resolved',
        reasonCode: 'sync_delay',
        note: 'Resolved by authorized Adama station manager.',
      },
    });
    const mercatoLogs = await apiRequest('/api/station-managers/audit-logs', {
      token: mercatoManagerToken,
    });
    assert.equal(mercatoLogs.status, 200);
    assert.equal((mercatoLogs.json?.['data'] as { total: number }).total, 0);
  });
});

