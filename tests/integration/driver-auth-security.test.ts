import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import bcrypt from 'bcryptjs';
import { app } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';

interface TestFixtureIds {
  regionIds: string[];
  stationIds: string[];
  routeIds: string[];
  developerIds: string[];
  federalManagerIds: string[];
  regionalManagerIds: string[];
  stationManagerIds: string[];
  operatorIds: string[];
  driverIds: string[];
  vehicleIds: string[];
  passengerIds: string[];
  tripIds: string[];
}

function makeEmptyIds(): TestFixtureIds {
  return {
    regionIds: [],
    stationIds: [],
    routeIds: [],
    developerIds: [],
    federalManagerIds: [],
    regionalManagerIds: [],
    stationManagerIds: [],
    operatorIds: [],
    driverIds: [],
    vehicleIds: [],
    passengerIds: [],
    tripIds: [],
  };
}

let phoneSeq = 0;
const phoneBase = Math.floor(Math.random() * 800_000 + 100_000);
function nextPhone(): string {
  phoneSeq += 1;
  return `+2519${phoneBase}${String(phoneSeq).padStart(2, '0')}`;
}

function uid(): string {
  return crypto.randomUUID().slice(0, 8);
}

async function cleanupFixtures(ids: TestFixtureIds): Promise<void> {
  const auditEntities = [
    ...ids.driverIds,
    ...ids.passengerIds,
    ...ids.tripIds,
  ];
  const actorIds = [...ids.driverIds, ...ids.passengerIds];

  if (auditEntities.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.entityId.in(auditEntities)).deleteAll();
  }
  if (actorIds.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.actorId.in(actorIds)).deleteAll();
  }
  if (ids.tripIds.length > 0) {
    await db.orm.public.Approval.where((a) => a.tripId.in(ids.tripIds)).deleteAll();
    await db.orm.public.DriverSettlement.where((s) => s.tripId.in(ids.tripIds)).deleteAll();
    await db.orm.public.Trip.where((t) => t.id.in(ids.tripIds)).deleteAll();
  }
  if (ids.vehicleIds.length > 0) {
    await db.orm.public.Vehicle.where((v) => v.id.in(ids.vehicleIds)).deleteAll();
  }
  if (ids.driverIds.length > 0) {
    await db.orm.public.Driver.where((d) => d.id.in(ids.driverIds)).deleteAll();
  }
  if (ids.passengerIds.length > 0) {
    await db.orm.public.Passenger.where((p) => p.id.in(ids.passengerIds)).deleteAll();
  }
  if (ids.routeIds.length > 0) {
    await db.orm.public.Route.where((r) => r.id.in(ids.routeIds)).deleteAll();
  }
  if (ids.operatorIds.length > 0) {
    await db.orm.public.StationOperator.where((o) => o.id.in(ids.operatorIds)).deleteAll();
  }
  if (ids.stationManagerIds.length > 0) {
    await db.orm.public.StationManager.where((m) => m.id.in(ids.stationManagerIds)).deleteAll();
  }
  if (ids.regionalManagerIds.length > 0) {
    await db.orm.public.RegionalManager.where((m) => m.id.in(ids.regionalManagerIds)).deleteAll();
  }
  if (ids.federalManagerIds.length > 0) {
    await db.orm.public.FederalManager.where((m) => m.id.in(ids.federalManagerIds)).deleteAll();
  }
  if (ids.developerIds.length > 0) {
    await db.orm.public.Developer.where((d) => d.id.in(ids.developerIds)).deleteAll();
  }
  if (ids.stationIds.length > 0) {
    await db.orm.public.Station.where((s) => s.id.in(ids.stationIds)).deleteAll();
  }
  if (ids.regionIds.length > 0) {
    await db.orm.public.Region.where((r) => r.id.in(ids.regionIds)).deleteAll();
  }
}

async function createBaseHierarchy(ids: TestFixtureIds, passwordHash: string) {
  const tag = uid();
  const now = new Date();

  const region = await db.orm.public.Region.create({
    name: `TestRegion-${tag}`,
    code: `TR-${tag}`,
    updatedAt: now,
  });
  ids.regionIds.push(region.id);

  const originStation = await db.orm.public.Station.create({
    name: `TestOrigin-${tag}`,
    city: 'Addis Ababa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  ids.stationIds.push(originStation.id);

  const destStation = await db.orm.public.Station.create({
    name: `TestDest-${tag}`,
    city: 'Hawassa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  ids.stationIds.push(destStation.id);

  const route = await db.orm.public.Route.create({
    originStationId: originStation.id,
    destinationStationId: destStation.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });
  ids.routeIds.push(route.id);

  const dev = await db.orm.public.Developer.create({
    name: `Dev ${tag}`,
    phone: nextPhone(),
    email: `dev-${tag}@safar.test`,
    passwordHash,
    updatedAt: now,
  });
  ids.developerIds.push(dev.id);

  const fed = await db.orm.public.FederalManager.create({
    name: `Fed ${tag}`,
    phone: nextPhone(),
    email: `fed-${tag}@safar.test`,
    passwordHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  ids.federalManagerIds.push(fed.id);

  const reg = await db.orm.public.RegionalManager.create({
    name: `Reg ${tag}`,
    phone: nextPhone(),
    email: `reg-${tag}@safar.test`,
    passwordHash,
    regionId: region.id,
    registeredByFedId: fed.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  ids.regionalManagerIds.push(reg.id);

  const stnMgr = await db.orm.public.StationManager.create({
    name: `StnMgr ${tag}`,
    phone: nextPhone(),
    email: `stnmgr-${tag}@safar.test`,
    passwordHash,
    stationId: originStation.id,
    registeredByRegionalId: reg.id,
    updatedAt: now,
  });
  ids.stationManagerIds.push(stnMgr.id);

  const operator = await db.orm.public.StationOperator.create({
    name: `Op ${tag}`,
    phone: nextPhone(),
    email: `op-${tag}@safar.test`,
    passwordHash,
    assignedStationId: originStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });
  ids.operatorIds.push(operator.id);

  return { originStation, destStation, route, operator };
}

describe('Driver account security integration', () => {
  let baseUrl = '';
  let server: ReturnType<typeof app.listen>;
  let ids: TestFixtureIds = makeEmptyIds();

  before(() => {
    server = app.listen(0);
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(() => {
    ids = makeEmptyIds();
    resetLoginRateLimit();
  });

  afterEach(async () => {
    resetLoginRateLimit();
    await cleanupFixtures(ids);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  it('requires a full set of failed attempts after an expired lockout before locking again', async () => {
    const now = new Date();
    const pinHash = await bcrypt.hash('123456', 10);
    const { operator } = await createBaseHierarchy(ids, pinHash);

    const driver = await db.orm.public.Driver.create({
      name: 'Expired Lockout Driver',
      phone: nextPhone(),
      passwordHash: pinHash,
      preferredLang: 'EN',
      failedAttempts: env.AUTH_MAX_FAILED_ATTEMPTS,
      lockedUntil: new Date(now.getTime() - 60_000),
      isActive: true,
      nationalId: `NID-${uid()}`,
      licenseNo: `LIC-${uid()}`,
      licenseExpiry: new Date(now.getTime() + 86_400_000 * 30),
      registeredByOperatorId: operator.id,
      updatedAt: now,
    });
    ids.driverIds.push(driver.id);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await fetch(`${baseUrl}/api/auth/driver/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: driver.phone, password: 'wrong-pin' }),
      });
      assert.equal(res.status, 401, `Attempt ${attempt} should not lock`);
      const body = (await res.json()) as {
        success: boolean;
        error: { code: string };
      };
      assert.equal(body.error.code, 'INVALID_CREDENTIALS');
    }

    const midState = await db.orm.public.Driver.where({ id: driver.id }).first();
    assert.ok(midState);
    assert.equal(midState.failedAttempts, 4);
    assert.equal(midState.lockedUntil, null);

    const fifthRes = await fetch(`${baseUrl}/api/auth/driver/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: driver.phone, password: 'wrong-pin' }),
    });
    assert.equal(fifthRes.status, 403);
    const fifthBody = (await fifthRes.json()) as {
      success: boolean;
      error: { code: string };
    };
    assert.equal(fifthBody.error.code, 'ACCOUNT_LOCKED');

    const lockedState = await db.orm.public.Driver.where({ id: driver.id }).first();
    assert.ok(lockedState);
    assert.equal(lockedState.failedAttempts, 5);
    assert.ok(lockedState.lockedUntil !== null && lockedState.lockedUntil.getTime() > Date.now());
  });

  it('checks PIN before revealing disabled account status and never issues a token', async () => {
    const now = new Date();
    const pinHash = await bcrypt.hash('123456', 10);
    const { operator } = await createBaseHierarchy(ids, pinHash);

    const driver = await db.orm.public.Driver.create({
      name: 'Disabled Driver',
      phone: nextPhone(),
      passwordHash: pinHash,
      preferredLang: 'EN',
      isActive: false,
      nationalId: `NID-${uid()}`,
      licenseNo: `LIC-${uid()}`,
      licenseExpiry: new Date(now.getTime() + 86_400_000 * 30),
      registeredByOperatorId: operator.id,
      updatedAt: now,
    });
    ids.driverIds.push(driver.id);

    const wrongRes = await fetch(`${baseUrl}/api/auth/driver/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: driver.phone, password: '000000' }),
    });
    assert.equal(wrongRes.status, 401);
    const wrongBody = (await wrongRes.json()) as {
      success: boolean;
      data?: unknown;
      error: { code: string };
    };
    assert.equal(wrongBody.error.code, 'INVALID_CREDENTIALS');
    assert.equal(wrongBody.data, undefined);

    const rightRes = await fetch(`${baseUrl}/api/auth/driver/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: driver.phone, password: '123456' }),
    });
    assert.equal(rightRes.status, 403);
    const rightBody = (await rightRes.json()) as {
      success: boolean;
      data?: unknown;
      error: { code: string };
    };
    assert.equal(rightBody.error.code, 'ACCOUNT_DISABLED');
    assert.equal(rightBody.data, undefined);

    // Unknown phone returns INVALID_CREDENTIALS cleanly
    const unknownRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: nextPhone(), password: '123456' }),
    });
    assert.equal(unknownRes.status, 401);
    const unknownBody = (await unknownRes.json()) as { error: { code: string } };
    assert.equal(unknownBody.error.code, 'INVALID_CREDENTIALS');
  });

  it('rejects valid token with 401 on trips, demand, language, and USSD simulator when deactivated, and restores access on reactivation', async () => {
    const now = new Date();
    const pinHash = await bcrypt.hash('123456', 10);
    const { operator } = await createBaseHierarchy(ids, pinHash);

    const driver = await db.orm.public.Driver.create({
      name: 'Toggle Active Driver',
      phone: nextPhone(),
      passwordHash: pinHash,
      preferredLang: 'EN',
      isActive: true,
      nationalId: `NID-${uid()}`,
      licenseNo: `LIC-${uid()}`,
      licenseExpiry: new Date(now.getTime() + 86_400_000 * 30),
      registeredByOperatorId: operator.id,
      updatedAt: now,
    });
    ids.driverIds.push(driver.id);

    const loginRes = await fetch(`${baseUrl}/api/auth/driver/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: driver.phone, password: '123456' }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as {
      data: { token: string };
    };
    const token = loginBody.data.token;
    const authHeaders = {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    };

    const callProtectedEndpoints = async () => {
      const tripsRes = await fetch(`${baseUrl}/api/trips`, { headers: authHeaders });
      const demandRes = await fetch(`${baseUrl}/api/drivers/demand`, { headers: authHeaders });
      const langRes = await fetch(`${baseUrl}/api/auth/language`, {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ preferredLang: 'AM' }),
      });
      const ussdSimRes = await fetch(`${baseUrl}/api/ussd/simulator`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sessionId: `sim-${uid()}`,
          text: '1*1',
          serviceCode: '*842*4#',
        }),
      });
      return { tripsRes, demandRes, langRes, ussdSimRes };
    };

    // Active -> all 200
    const activeResults = await callProtectedEndpoints();
    assert.equal(activeResults.tripsRes.status, 200);
    assert.equal(activeResults.demandRes.status, 200);
    assert.equal(activeResults.langRes.status, 200);
    assert.equal(activeResults.ussdSimRes.status, 200);

    // Deactivate driver in DB
    await db.orm.public.Driver.where({ id: driver.id }).update({
      isActive: false,
      updatedAt: new Date(),
    });

    // Deactivated -> all 401 ACCOUNT_DISABLED immediately
    const deactivatedResults = await callProtectedEndpoints();
    for (const [label, res] of Object.entries(deactivatedResults)) {
      assert.equal(res.status, 401, `${label} must return 401 when deactivated`);
      const body = (await res.json()) as { error: { code: string } };
      assert.equal(body.error.code, 'ACCOUNT_DISABLED', `${label} code must be ACCOUNT_DISABLED`);
    }

    // USSD gateway also refuses deactivated driver
    if (env.USSD_GATEWAY_SECRET) {
      const gatewayRes = await fetch(`${baseUrl}/api/ussd`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-ussd-gateway-secret': env.USSD_GATEWAY_SECRET,
        },
        body: JSON.stringify({
          sessionId: `gw-${uid()}`,
          phoneNumber: driver.phone,
          text: '1*1',
          serviceCode: '*842*4#',
        }),
      });
      assert.equal(gatewayRes.status, 200);
      const gatewayBody = (await gatewayRes.json()) as {
        data: { type: string; response: string };
      };
      assert.equal(gatewayBody.data.type, 'END');
      assert.match(gatewayBody.data.response, /not registered|አልተመዘገበም|hin galmoofne/i);
    }

    // Reactivate driver in DB -> same token works again
    await db.orm.public.Driver.where({ id: driver.id }).update({
      isActive: true,
      updatedAt: new Date(),
    });

    const reactivatedResults = await callProtectedEndpoints();
    assert.equal(reactivatedResults.tripsRes.status, 200);
    assert.equal(reactivatedResults.demandRes.status, 200);
    assert.equal(reactivatedResults.langRes.status, 200);
    assert.equal(reactivatedResults.ussdSimRes.status, 200);
  });

  it('rate limits on the 11th request with Retry-After, shares limit across phone spellings, and spares other phones', async () => {
    const now = new Date();
    const pinHash = await bcrypt.hash('123456', 10);
    const { operator } = await createBaseHierarchy(ids, pinHash);

    const driver1 = await db.orm.public.Driver.create({
      name: 'Rate Limit Driver 1',
      phone: nextPhone(),
      passwordHash: pinHash,
      preferredLang: 'EN',
      isActive: true,
      nationalId: `NID-${uid()}`,
      licenseNo: `LIC-${uid()}`,
      licenseExpiry: new Date(now.getTime() + 86_400_000 * 30),
      registeredByOperatorId: operator.id,
      updatedAt: now,
    });
    ids.driverIds.push(driver1.id);

    const driver2 = await db.orm.public.Driver.create({
      name: 'Rate Limit Driver 2',
      phone: nextPhone(),
      passwordHash: pinHash,
      preferredLang: 'EN',
      isActive: true,
      nationalId: `NID-${uid()}`,
      licenseNo: `LIC-${uid()}`,
      licenseExpiry: new Date(now.getTime() + 86_400_000 * 30),
      registeredByOperatorId: operator.id,
      updatedAt: now,
    });
    ids.driverIds.push(driver2.id);

    const local0 = `0${driver1.phone.slice(4)}`; // 09...
    const bare251 = driver1.phone.slice(1); // 2519...
    const spaced = `+251 ${driver1.phone.slice(4, 7)}-${driver1.phone.slice(7)}`; // +251 9xx-xxxxxx
    const spellings = [
      driver1.phone,
      local0,
      bare251,
      spaced,
      driver1.phone,
      local0,
      bare251,
      spaced,
      driver1.phone,
      local0,
    ];

    for (let i = 0; i < spellings.length; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phone: spellings[i], password: '123456' }),
      });
      assert.equal(res.status, 200, `Request ${i + 1} should succeed`);
    }

    // 11th request using another spelling of the same number hits 429
    const limitedRes = await fetch(`${baseUrl}/api/auth/driver/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: bare251, password: '123456' }),
    });
    assert.equal(limitedRes.status, 429);
    const retryAfter = limitedRes.headers.get('retry-after');
    assert.ok(retryAfter !== null && Number(retryAfter) >= 1);
    const limitedBody = (await limitedRes.json()) as {
      success: boolean;
      error: { code: string; message: string };
    };
    assert.equal(limitedBody.success, false);
    assert.equal(limitedBody.error.code, 'RATE_LIMITED');

    // Another phone number from the same IP is NOT affected
    const otherPhoneRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: driver2.phone, password: '123456' }),
    });
    assert.equal(otherPhoneRes.status, 200);
  });
});
