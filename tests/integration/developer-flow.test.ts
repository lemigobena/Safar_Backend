import '../unit/testEnv.js';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { createApp } from '../../src/app.js';
import { db } from '../../src/config/db.js';

let server: Server;
let baseUrl = '';

const tag = crypto.randomBytes(4).toString('hex').toLowerCase();
const created = {
  regionId: '',
  developerId: '',
  federalManagerId: '',
  regionalManagerId: '',
  developerEmail: `lemi.${tag}@safar.gov.et`,
  developerPhone: `+2519${String(Math.floor(10000000 + Math.random() * 89999999)).slice(0, 8)}`,
};

async function apiFetch(
  urlPath: string,
  options: RequestInit = {},
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body };
}

describe('Developer Backend Live PostgreSQL Integration Flow', () => {
  before(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const now = new Date();
    const region = await db.orm.public.Region.create({
      name: `Test Region ${tag}`,
      code: `TR-${tag.toUpperCase()}`,
      updatedAt: now,
    });
    created.regionId = region.id;

    const passwordHash = await bcrypt.hash('SafarPass123', 10);
    const dev = await db.orm.public.Developer.create({
      name: 'Lemi Integration Dev',
      email: created.developerEmail,
      phone: created.developerPhone,
      passwordHash,
      preferredLang: 'EN',
      readOnlyAccess: true,
      updatedAt: now,
    });
    created.developerId = dev.id;
  });

  after(async () => {
    try {
      if (created.regionalManagerId) {
        await db.orm.public.RegionalManager.where({ id: created.regionalManagerId }).delete();
      }
      if (created.federalManagerId) {
        await db.orm.public.FederalManager.where({ id: created.federalManagerId }).delete();
      }
      if (created.developerId) {
        await db.orm.public.Developer.where({ id: created.developerId }).delete();
      }
      if (created.regionId) {
        await db.orm.public.Region.where({ id: created.regionId }).delete();
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      await db.close();
    }
  });

  it('runs Developer login -> /me -> diagnostics -> gateways -> config -> account provisioning -> status toggle -> audit cursor stream', async () => {
    // 1. Developer Login
    const loginRes = await apiFetch('/api/auth/developer/login', {
      method: 'POST',
      body: JSON.stringify({
        email: created.developerEmail,
        password: 'SafarPass123',
      }),
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.data.role, 'DEVELOPER');
    const token = loginRes.body.data.token as string;
    assert.ok(token);

    const authHeaders = { authorization: `Bearer ${token}` };

    // 2. /api/auth/me
    const meRes = await apiFetch('/api/auth/me', { headers: authHeaders });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.user.email, created.developerEmail);
    assert.equal(meRes.body.data.user.readOnlyAccess, true);

    // 3. Diagnostics & Gateways
    const diagRes = await apiFetch('/api/developers/diagnostics', { headers: authHeaders });
    assert.equal(diagRes.status, 200);
    assert.equal(diagRes.body.data.serviceStatus, 'Healthy');
    assert.ok(Array.isArray(diagRes.body.data.gateways));

    const gwTimeoutRes = await apiFetch('/api/developers/gateways?simulateTimeout=true', {
      headers: authHeaders,
    });
    assert.equal(gwTimeoutRes.status, 200);
    assert.ok(
      gwTimeoutRes.body.data.gateways.some((g: any) => g.status === 'Degraded'),
    );

    // 4. Patch config (and restore 10m TTL)
    const patchCfgRes = await apiFetch('/api/developers/config', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ seatLockTtlMinutes: 12 }),
    });
    assert.equal(patchCfgRes.status, 200);
    assert.equal(patchCfgRes.body.data.seatLockTtlMinutes, 12);

    await apiFetch('/api/developers/config', {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ seatLockTtlMinutes: 10 }),
    });

    // 5. Provision Federal & Regional Managers
    const fedRes = await apiFetch('/api/developers/accounts', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: `Federal ${tag}`,
        email: `fed.${tag}@safar.gov.et`,
        phone: `+25191${String(Math.floor(1000000 + Math.random() * 8999999))}`,
        password: 'StrongPassword123',
        role: 'FederalManager',
        preferredLang: 'EN',
      }),
    });
    assert.equal(fedRes.status, 201);
    created.federalManagerId = fedRes.body.data.id;

    const regRes = await apiFetch('/api/developers/accounts', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: `Regional ${tag}`,
        email: `reg.${tag}@safar.gov.et`,
        phone: `+25192${String(Math.floor(1000000 + Math.random() * 8999999))}`,
        password: 'StrongPassword123',
        role: 'RegionalManager',
        regionId: created.regionId,
        preferredLang: 'AO',
      }),
    });
    assert.equal(regRes.status, 201);
    created.regionalManagerId = regRes.body.data.id;

    // 6. Toggle account status & clear lockout
    const toggleRes = await apiFetch(
      `/api/developers/accounts/${created.regionalManagerId}/status`,
      {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ role: 'RegionalManager', isActive: false }),
      },
    );
    assert.equal(toggleRes.status, 200);
    assert.equal(toggleRes.body.data.isActive, false);

    const unlockRes = await apiFetch(
      `/api/developers/accounts/${created.regionalManagerId}/unlock`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ role: 'RegionalManager' }),
      },
    );
    assert.equal(unlockRes.status, 200);
    assert.equal(unlockRes.body.data.failedAttempts, 0);

    // 6b. Workbench: Runtime telemetry, Seat-Lock sweep job, USSD simulation, SMS outbox & Webhook HMAC verifier
    const runtimeRes = await apiFetch('/api/developers/runtime', { headers: authHeaders });
    assert.equal(runtimeRes.status, 200);
    assert.ok(runtimeRes.body.data.nodeVersion);
    assert.equal(runtimeRes.body.data.database.status, 'Healthy');

    const sweepRes = await apiFetch('/api/developers/jobs/seat-lock-sweep', {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(sweepRes.status, 200);
    assert.equal(typeof sweepRes.body.data.expiredCount, 'number');

    const ussdRes = await apiFetch('/api/developers/ussd/simulate', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: `dev-ussd-${tag}`,
        phoneNumber: '+251911000001',
        text: '',
      }),
    });
    assert.equal(ussdRes.status, 200);
    assert.equal(ussdRes.body.data.type, 'CON');

    const smsRes = await apiFetch('/api/developers/sms-outbox', { headers: authHeaders });
    assert.equal(smsRes.status, 200);
    assert.ok(Array.isArray(smsRes.body.data.messages));

    const webhookVerifyRes = await apiFetch('/api/developers/gateways/verify-webhook', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        provider: 'TELEBIRR',
        rawPayload: JSON.stringify({
          txRef: 'SFR-TX-TEST01',
          status: 'PAID',
          amount: 650,
          currency: 'ETB',
        }),
      }),
    });
    assert.equal(webhookVerifyRes.status, 200);
    assert.equal(webhookVerifyRes.body.data.signatureValid, true);
    assert.equal(webhookVerifyRes.body.data.payloadValid, true);

    // 7. Read-only audit cursor pagination + detail fetch
    const auditPage1 = await apiFetch('/api/audit?limit=2&actorRole=DEVELOPER', {
      headers: authHeaders,
    });
    assert.equal(auditPage1.status, 200);
    assert.equal(auditPage1.body.data.items.length, 2);
    assert.ok(auditPage1.body.data.nextCursor);

    const auditPage2 = await apiFetch(
      `/api/audit?limit=2&actorRole=DEVELOPER&cursor=${auditPage1.body.data.nextCursor}`,
      { headers: authHeaders },
    );
    assert.equal(auditPage2.status, 200);
    assert.ok(auditPage2.body.data.items.length >= 1);

    const firstId = auditPage1.body.data.items[0].id as string;
    const auditDetail = await apiFetch(`/api/audit/${firstId}`, {
      headers: authHeaders,
    });
    assert.equal(auditDetail.status, 200);
    assert.equal(auditDetail.body.data.id, firstId);
  });
});
