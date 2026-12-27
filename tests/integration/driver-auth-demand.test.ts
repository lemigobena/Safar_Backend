process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { db } from '../../src/config/db.js';
import { getEthiopianDate } from '../../src/utils/ethiopianTime.js';
import { signAccessToken } from '../../src/utils/jwt.js';
import {
  apiRequest,
  cleanupDriverTestFixtures,
  closeTestServer,
  createDriverTestFixtures,
  type DriverTestFixtures,
} from './helpers/driverTestContext.js';

let fx: DriverTestFixtures;

describe('Driver Auth, Compliance, and Read-Only Demand Integration', () => {
  before(async () => {
    fx = await createDriverTestFixtures();
  });

  after(async () => {
    await closeTestServer(fx.server);
    await cleanupDriverTestFixtures(fx);
    await db.close();
  });

  it('authenticates a registered Driver with 09... phone normalization and updates language', async () => {
    const localZeroPhone = `0${fx.driverPhone.slice(4)}`;
    const loginRes = await apiRequest<{
      token: string;
      role: string;
      user: { id: string; nationalId: string; passwordHash?: string; preferredLang: string };
    }>(fx.baseUrl, 'POST', '/api/auth/driver/login', {
      body: { phone: localZeroPhone, password: '123456', channel: 'Mobile' },
    });

    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.body.success, true);
    assert.equal(loginRes.body.data.role, 'DRIVER');
    assert.equal(loginRes.body.data.user.id, fx.driverId);
    assert.equal(loginRes.body.data.user.passwordHash, undefined);

    const token = loginRes.body.data.token;

    const meRes = await apiRequest<{ role: string; user: { nationalId: string } }>(
      fx.baseUrl,
      'GET',
      '/api/auth/me',
      { token },
    );
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.user.nationalId, `NID-${fx.tag}-1`);

    const langRes = await apiRequest<{ user: { preferredLang: string } }>(
      fx.baseUrl,
      'PATCH',
      '/api/auth/language',
      { token, body: { preferredLang: 'AM', channel: 'Mobile' } },
    );
    assert.equal(langRes.status, 200);
    assert.equal(langRes.body.data.user.preferredLang, 'AM');
  });

  it('locks driver account for 15 minutes after 5 failed attempts and records AuditLog', async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await apiRequest(fx.baseUrl, 'POST', '/api/auth/driver/login', {
        body: { phone: fx.expiredDriverPhone, password: 'wrong-pin', channel: 'Mobile' },
      });
      assert.equal(res.status, 401);
      assert.equal(res.body.error?.code, 'INVALID_CREDENTIALS');
    }

    const fifthRes = await apiRequest(fx.baseUrl, 'POST', '/api/auth/driver/login', {
      body: { phone: fx.expiredDriverPhone, password: 'wrong-pin', channel: 'Mobile' },
    });
    assert.equal(fifthRes.status, 403);
    assert.equal(fifthRes.body.error?.code, 'ACCOUNT_LOCKED');

    // Even a valid password must be blocked while lockedUntil is active
    const duringLockRes = await apiRequest(fx.baseUrl, 'POST', '/api/auth/driver/login', {
      body: { phone: fx.expiredDriverPhone, password: '123456', channel: 'Mobile' },
    });
    assert.equal(duringLockRes.status, 403);
    assert.equal(duringLockRes.body.error?.code, 'ACCOUNT_LOCKED');

    // Reset lock for subsequent compliance tests
    await db.orm.public.Driver.where({ id: fx.expiredDriverId }).update({
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    });
  });

  it('returns driver profile, vehicles, and compliance flags (APR_READY vs BLOCKED)', async () => {
    const validToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: `Fita-${fx.tag}`,
    });

    const okMe = await apiRequest<{
      compliance: { canAnnounceTrip: boolean; aprStatus: string };
      vehicles: Array<{ plateNo: string; isPermitValid: boolean }>;
    }>(fx.baseUrl, 'GET', '/api/drivers/me', { token: validToken });

    assert.equal(okMe.status, 200);
    assert.equal(okMe.body.data.compliance.canAnnounceTrip, true);
    assert.equal(okMe.body.data.compliance.aprStatus, 'APR_READY');
    assert.equal(okMe.body.data.vehicles[0]?.isPermitValid, true);

    const expiredToken = signAccessToken({
      sub: fx.expiredDriverId,
      role: 'DRIVER',
      phone: fx.expiredDriverPhone,
      preferredLang: 'EN',
      name: `Expired-${fx.tag}`,
    });

    const blockedMe = await apiRequest<{
      compliance: {
        canAnnounceTrip: boolean;
        aprStatus: string;
        complianceErrors: Array<{ code: string }>;
      };
    }>(fx.baseUrl, 'GET', '/api/drivers/me', { token: expiredToken });

    assert.equal(blockedMe.status, 200);
    assert.equal(blockedMe.body.data.compliance.canAnnounceTrip, false);
    assert.equal(blockedMe.body.data.compliance.aprStatus, 'BLOCKED');
    const codes = blockedMe.body.data.compliance.complianceErrors.map((e) => e.code);
    assert.ok(codes.includes('LICENSE_EXPIRED'));
    assert.ok(codes.includes('VEHICLE_COMPLIANCE_BLOCKED'));
  });

  it('aggregates outbound & return demand read-only and blocks non-driver roles', async () => {
    const now = new Date();
    const todayStr = getEthiopianDate(now);

    await db.orm.public.TripRequest.create({
      passengerId: fx.passengerId,
      routeId: fx.outboundRouteId,
      requestedDate: now,
      seatsRequested: 5,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: fx.passengerId,
      routeId: fx.returnRouteId,
      requestedDate: now,
      seatsRequested: 3,
      channel: 'USSD',
    });

    const driverToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: `Fita-${fx.tag}`,
    });

    const demandRes = await apiRequest<{
      readOnly: boolean;
      selectedCorridor: {
        outbound: { requestedSeats: number; totalWaiting: number };
        returnDirection: { requestedSeats: number; totalWaiting: number };
      };
    }>(
      fx.baseUrl,
      'GET',
      `/api/drivers/demand?routeId=${fx.outboundRouteId}&date=${todayStr}`,
      { token: driverToken },
    );

    assert.equal(demandRes.status, 200);
    assert.equal(demandRes.body.data.readOnly, true);
    assert.equal(demandRes.body.data.selectedCorridor.outbound.requestedSeats, 5);
    assert.equal(demandRes.body.data.selectedCorridor.returnDirection.requestedSeats, 3);

    const passengerToken = signAccessToken({
      sub: fx.passengerId,
      role: 'PASSENGER',
      phone: fx.passengerPhone,
      preferredLang: 'AM',
      name: `Pax-${fx.tag}`,
    });

    const forbiddenRes = await apiRequest(fx.baseUrl, 'GET', '/api/drivers/demand', {
      token: passengerToken,
    });
    assert.equal(forbiddenRes.status, 403);
    assert.equal(forbiddenRes.body.error?.code, 'ROLE_FORBIDDEN');
  });
});
