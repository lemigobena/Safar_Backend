process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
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

let fx: DriverTestFixtures;
let driverToken = '';
let announcedTripId = '';
let ussdHeaders: Record<string, string> = {};

describe('Driver Trips, Manifest Privacy, Settlements, Delay/Cancel & *842# USSD', () => {
  before(async () => {
    clearRecentSimulatedSms();
    assert.ok(env.USSD_GATEWAY_SECRET, 'USSD_GATEWAY_SECRET must be set for tests');
    ussdHeaders = { 'X-USSD-Gateway-Secret': env.USSD_GATEWAY_SECRET };
    fx = await createDriverTestFixtures();
    driverToken = signAccessToken({
      sub: fx.driverId,
      role: 'DRIVER',
      phone: fx.driverPhone,
      preferredLang: 'EN',
      name: `Fita-${fx.tag}`,
    });
  });

  after(async () => {
    await closeTestServer(fx.server);
    await cleanupDriverTestFixtures(fx);
    await db.close();
  });

  it('announces intended trip with official fare and enforces capacity & license guards', async () => {
    const futureDep = new Date(Date.now() + 3 * 60 * 60_000).toISOString();

    // Reject seats > vehicle capacity (44)
    const overCap = await apiRequest(fx.baseUrl, 'POST', '/api/trips', {
      token: driverToken,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: futureDep,
        offeredSeats: 60,
        channel: 'Mobile',
      },
    });
    assert.equal(overCap.status, 400);
    assert.equal(overCap.body.error?.code, 'CAPACITY_EXCEEDED');

    // Reject expired license driver
    const expiredToken = signAccessToken({
      sub: fx.expiredDriverId,
      role: 'DRIVER',
      phone: fx.expiredDriverPhone,
      preferredLang: 'EN',
      name: `Expired-${fx.tag}`,
    });
    const expiredRes = await apiRequest(fx.baseUrl, 'POST', '/api/trips', {
      token: expiredToken,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.expiredVehicleId,
        plannedDeparture: futureDep,
        channel: 'Mobile',
      },
    });
    assert.equal(expiredRes.status, 403);
    assert.equal(expiredRes.body.error?.code, 'LICENSE_EXPIRED');

    // Valid announcement
    const created = await apiRequest<{
      trip: {
        id: string;
        status: string;
        officialFareEtb: number;
        availableSeats: number;
      };
    }>(fx.baseUrl, 'POST', '/api/trips', {
      token: driverToken,
      body: {
        routeId: fx.outboundRouteId,
        vehicleId: fx.vehicleId,
        plannedDeparture: futureDep,
        offeredSeats: 44,
        channel: 'Mobile',
      },
    });

    assert.equal(created.status, 201);
    assert.equal(created.body.data.trip.status, 'Announced');
    assert.equal(created.body.data.trip.officialFareEtb, 650);
    assert.equal(created.body.data.trip.availableSeats, 44);
    announcedTripId = created.body.data.trip.id;
  });

  it('returns passenger manifest without payment credentials and computes cash settlement ledger', async () => {
    const now = new Date();

    const mobRes = await db.orm.public.Reservation.create({
      tripId: announcedTripId,
      passengerId: fx.passengerId,
      seatNo: 1,
      bookingCode: `SFR-${fx.tag}-1`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: mobRes.id,
      amount: '650.00',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: `TX-${fx.tag}-1`,
      updatedAt: now,
    });

    const walkRes = await db.orm.public.Reservation.create({
      tripId: announcedTripId,
      walkInName: 'WalkIn Passenger',
      walkInPhone: '+251911776655',
      seatNo: 2,
      bookingCode: `WLK-${fx.tag}-2`,
      channel: 'WalkIn',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: walkRes.id,
      amount: '650.00',
      method: 'OperatorCash',
      status: 'Paid',
      collectedByOperatorId: fx.operatorId,
      updatedAt: now,
    });

    await db.orm.public.DriverSettlement.create({
      tripId: announcedTripId,
      driverId: fx.driverId,
      operatorId: fx.operatorId,
      amount: '1105.00',
      settledAt: now,
    });

    const manifestRes = await apiRequest<{
      manifest: Array<Record<string, unknown>>;
      trip: { confirmedSeats: number };
    }>(fx.baseUrl, 'GET', `/api/trips/${announcedTripId}/manifest`, {
      token: driverToken,
    });

    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.body.data.trip.confirmedSeats, 2);
    assert.equal(manifestRes.body.data.manifest.length, 2);

    assert.deepEqual(
      manifestRes.body.data.manifest.map((item) => [item['channel'], item['paidWith']]),
      [
        ['Mobile', 'Digital'],
        ['WalkIn', 'Cash'],
      ],
    );
    for (const item of manifestRes.body.data.manifest) {
      assert.equal('phone' in item, false);
      assert.equal('txRef' in item, false);
      assert.equal('payment' in item, false);
    }

    const settleRes = await apiRequest<{
      settlement: {
        grossFaresEtb: number;
        mobileMoneyEtb: number;
        walkInCashEtb: number;
        netDriverPayoutEtb: number;
        cashHandoverEtb: number;
        settlementStatus: string;
        [key: string]: unknown;
      };
    }>(fx.baseUrl, 'GET', `/api/drivers/trips/${announcedTripId}/settlement`, {
      token: driverToken,
    });

    assert.equal(settleRes.status, 200);
    assert.equal(settleRes.body.data.settlement.grossFaresEtb, 1300);
    assert.equal(settleRes.body.data.settlement.mobileMoneyEtb, 650);
    assert.equal(settleRes.body.data.settlement.walkInCashEtb, 650);
    assert.equal(settleRes.body.data.settlement.netDriverPayoutEtb, 1105);
    assert.equal(settleRes.body.data.settlement.cashHandoverEtb, 650);
    assert.equal(settleRes.body.data.settlement.settlementStatus, 'SETTLED');
    assert.equal(
      Object.keys(settleRes.body.data.settlement).some((key) => key.startsWith('stationFee')),
      false,
    );
  });

  it('reports delay and cancellation with RefundPending updates and localized SMS alerts', async () => {
    clearRecentSimulatedSms();

    const delayRes = await apiRequest<{
      status: string;
      notificationsSent: number;
    }>(fx.baseUrl, 'PATCH', `/api/trips/${announcedTripId}/status`, {
      token: driverToken,
      body: {
        status: 'Delayed',
        delayMinutes: 30,
        reason: 'Highway traffic near Modjo',
        channel: 'Mobile',
      },
    });

    assert.equal(delayRes.status, 200);
    assert.equal(delayRes.body.data.status, 'Delayed');
    assert.equal(delayRes.body.data.notificationsSent, 2);

    const smsAfterDelay = getRecentSimulatedSms();
    assert.equal(smsAfterDelay.length, 2);
    assert.ok(smsAfterDelay.some((m) => m.lang === 'AM'));

    clearRecentSimulatedSms();

    const cancelRes = await apiRequest<{
      status: string;
      notificationsSent: number;
      refundsInitiated: number;
    }>(fx.baseUrl, 'PATCH', `/api/trips/${announcedTripId}/status`, {
      token: driverToken,
      body: {
        status: 'Cancelled',
        reason: 'Mechanical check required',
        channel: 'Mobile',
      },
    });

    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.body.data.status, 'Cancelled');
    assert.equal(cancelRes.body.data.notificationsSent, 2);
    assert.equal(cancelRes.body.data.refundsInitiated, 2);
  });

  it('serves *842# and *842*4# Driver USSD menus for demand and trip announcement', async () => {
    clearRecentSimulatedSms();

    const step0 = await apiRequest<{ type: string; response: string }>(
      fx.baseUrl,
      'POST',
      '/api/ussd/session',
      {
        headers: ussdHeaders,
        body: {
          sessionId: `ussd-${fx.tag}-1`,
          phoneNumber: fx.driverPhone,
          text: '',
          serviceCode: '*842#',
        },
      },
    );
    assert.equal(step0.status, 200);
    assert.equal(step0.body.data.type, 'CON');
    assert.ok(step0.body.data.response.includes('*842#'));

    const demandUssd = await apiRequest<{ type: string; response: string }>(
      fx.baseUrl,
      'POST',
      '/api/ussd/session',
      {
        headers: ussdHeaders,
        body: {
          sessionId: `ussd-${fx.tag}-2`,
          phoneNumber: fx.driverPhone,
          text: '1*4*1*1',
          serviceCode: '*842#',
        },
      },
    );
    assert.equal(demandUssd.status, 200);
    assert.equal(demandUssd.body.data.type, 'CON');
    assert.ok(demandUssd.body.data.response.includes('Demand'));

    const announceUssd = await apiRequest<{ type: string; response: string }>(
      fx.baseUrl,
      'POST',
      '/api/ussd/session',
      {
        headers: ussdHeaders,
        body: {
          sessionId: `ussd-${fx.tag}-3`,
          phoneNumber: fx.driverPhone,
          text: '2*1*2*0800*1*1',
          serviceCode: '*842*4#',
        },
      },
    );
    assert.equal(announceUssd.status, 200);
    assert.equal(announceUssd.body.data.type, 'END');
    assert.ok(announceUssd.body.data.response.includes('Trip announced'));
    assert.ok(getRecentSimulatedSms().length >= 1);
  });
});
