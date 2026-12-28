import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import bcrypt from 'bcryptjs';
import {
  clearRecentSimulatedSms,
  getRecentSimulatedSms,
  setSmsSenderOverride,
} from '../../src/adapters/ussdSms.adapter.js';
import { app } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import { getEthiopianDate } from '../../src/utils/ethiopianTime.js';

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
  reservationIds: string[];
  paymentIds: string[];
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
    reservationIds: [],
    paymentIds: [],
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
    ...ids.reservationIds,
    ...ids.paymentIds,
  ];
  const actorIds = [...ids.driverIds, ...ids.passengerIds];

  if (auditEntities.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.entityId.in(auditEntities)).deleteAll();
  }
  if (actorIds.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.actorId.in(actorIds)).deleteAll();
  }
  if (ids.reservationIds.length > 0) {
    await db.orm.public.Payment.where((p) => p.reservationId.in(ids.reservationIds)).deleteAll();
  }
  if (ids.tripIds.length > 0) {
    await db.orm.public.Reservation.where((r) => r.tripId.in(ids.tripIds)).deleteAll();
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

async function createDriverWithTrip(
  baseUrl: string,
  ids: TestFixtureIds,
): Promise<{
  driverId: string;
  routeId: string;
  tripId: string;
  plannedDeparture: Date;
  token: string;
}> {
  const tag = uid();
  const now = new Date();
  const pinHash = await bcrypt.hash('123456', 10);

  const region = await db.orm.public.Region.create({
    name: `TestRegion-${tag}`,
    code: `TR-${tag}`,
    updatedAt: now,
  });
  ids.regionIds.push(region.id);

  const originStation = await db.orm.public.Station.create({
    name: `Origin-${tag}`,
    city: 'Addis Ababa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  ids.stationIds.push(originStation.id);

  const destStation = await db.orm.public.Station.create({
    name: `Dest-${tag}`,
    city: 'Adama',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  ids.stationIds.push(destStation.id);

  const route = await db.orm.public.Route.create({
    originStationId: originStation.id,
    destinationStationId: destStation.id,
    officialFare: '220.00',
    distanceKm: 99,
    isActive: true,
    updatedAt: now,
  });
  ids.routeIds.push(route.id);

  const dev = await db.orm.public.Developer.create({
    name: `Dev ${tag}`,
    phone: nextPhone(),
    email: `dev-${tag}@safar.test`,
    passwordHash: pinHash,
    updatedAt: now,
  });
  ids.developerIds.push(dev.id);

  const fed = await db.orm.public.FederalManager.create({
    name: `Fed ${tag}`,
    phone: nextPhone(),
    email: `fed-${tag}@safar.test`,
    passwordHash: pinHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  ids.federalManagerIds.push(fed.id);

  const reg = await db.orm.public.RegionalManager.create({
    name: `Reg ${tag}`,
    phone: nextPhone(),
    email: `reg-${tag}@safar.test`,
    passwordHash: pinHash,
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
    passwordHash: pinHash,
    stationId: originStation.id,
    registeredByRegionalId: reg.id,
    updatedAt: now,
  });
  ids.stationManagerIds.push(stnMgr.id);

  const operator = await db.orm.public.StationOperator.create({
    name: `Op ${tag}`,
    phone: nextPhone(),
    email: `op-${tag}@safar.test`,
    passwordHash: pinHash,
    assignedStationId: originStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });
  ids.operatorIds.push(operator.id);

  const driver = await db.orm.public.Driver.create({
    name: `Driver ${tag}`,
    phone: nextPhone(),
    passwordHash: pinHash,
    preferredLang: 'EN',
    isActive: true,
    nationalId: `NID-${tag}`,
    licenseNo: `LIC-${tag}`,
    licenseExpiry: new Date(now.getTime() + 86_400_000 * 30),
    registeredByOperatorId: operator.id,
    assignedRouteId: route.id,
    updatedAt: now,
  });
  ids.driverIds.push(driver.id);

  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: `ET-${tag}`,
    seatCapacity: 44,
    permitExpiry: new Date(now.getTime() + 86_400_000 * 30),
    driverId: driver.id,
    updatedAt: now,
  });
  ids.vehicleIds.push(vehicle.id);

  const plannedDeparture = new Date(now.getTime() + 3_600_000 * 2);
  const trip = await db.orm.public.Trip.create({
    routeId: route.id,
    stationId: originStation.id,
    driverId: driver.id,
    vehicleId: vehicle.id,
    plannedDeparture,
    status: 'Announced',
    isFlagged: false,
    updatedAt: now,
  });
  ids.tripIds.push(trip.id);

  const loginRes = await fetch(`${baseUrl}/api/auth/driver/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: driver.phone, password: '123456' }),
  });
  assert.equal(loginRes.status, 200);
  const loginBody = (await loginRes.json()) as { data: { token: string } };

  return {
    driverId: driver.id,
    routeId: route.id,
    tripId: trip.id,
    plannedDeparture,
    token: loginBody.data.token,
  };
}

async function createPassenger(ids: TestFixtureIds, name: string) {
  const now = new Date();
  const hash = await bcrypt.hash('pass123', 10);
  const passenger = await db.orm.public.Passenger.create({
    name,
    phone: nextPhone(),
    passwordHash: hash,
    preferredLang: 'EN',
    isActive: true,
    updatedAt: now,
  });
  ids.passengerIds.push(passenger.id);
  return passenger;
}

describe('Complete trip cancellation integration', () => {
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
    clearRecentSimulatedSms();
    setSmsSenderOverride(null);
  });

  afterEach(async () => {
    setSmsSenderOverride(null);
    mock.restoreAll();
    clearRecentSimulatedSms();
    resetLoginRateLimit();
    await cleanupFixtures(ids);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  it('cancels Confirmed and Locked reservations, refunds Paid payments, writes audit logs, notifies Confirmed passengers, and excludes cancelled tickets from seats/demand/settlement', async () => {
    const { driverId, routeId, tripId, plannedDeparture, token } = await createDriverWithTrip(
      baseUrl,
      ids,
    );
    const tripDate = getEthiopianDate(plannedDeparture);
    const now = new Date();
    const futureLock = new Date(now.getTime() + 10 * 60_000);

    const paxPaid = await createPassenger(ids, 'Paid Pax');
    const paxUnpaid = await createPassenger(ids, 'Unpaid Pax');
    const paxHold = await createPassenger(ids, 'Hold Pax');
    const paxCancelled = await createPassenger(ids, 'Already Cancelled Pax');
    const paxExpired = await createPassenger(ids, 'Expired Pax');

    const resPaid = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxPaid.id,
      seatNo: 1,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    const resUnpaid = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxUnpaid.id,
      seatNo: 2,
      bookingCode: `B-${uid()}`,
      channel: 'Web',
      status: 'Confirmed',
      updatedAt: now,
    });
    const resHold = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxHold.id,
      seatNo: 3,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: futureLock,
      updatedAt: now,
    });
    const resAlreadyCancelled = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxCancelled.id,
      seatNo: 4,
      bookingCode: `B-${uid()}`,
      channel: 'USSD',
      status: 'Cancelled',
      lockedUntil: null,
      updatedAt: now,
    });
    const resExpired = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxExpired.id,
      seatNo: 5,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Expired',
      lockedUntil: null,
      updatedAt: now,
    });
    ids.reservationIds.push(
      resPaid.id,
      resUnpaid.id,
      resHold.id,
      resAlreadyCancelled.id,
      resExpired.id,
    );

    const payPaid = await db.orm.public.Payment.create({
      reservationId: resPaid.id,
      amount: '220.00',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: `TX-${uid()}`,
      updatedAt: now,
    });
    const payPending = await db.orm.public.Payment.create({
      reservationId: resUnpaid.id,
      amount: '220.00',
      method: 'MobileMoney',
      status: 'Pending',
      txRef: `TX-${uid()}`,
      updatedAt: now,
    });
    const payHoldPending = await db.orm.public.Payment.create({
      reservationId: resHold.id,
      amount: '220.00',
      method: 'MobileMoney',
      status: 'Pending',
      txRef: `TX-${uid()}`,
      updatedAt: now,
    });
    ids.paymentIds.push(payPaid.id, payPending.id, payHoldPending.id);

    const cancelRes = await fetch(`${baseUrl}/api/trips/${tripId}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Cancelled',
        reason: 'Mechanical issue',
      }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelBody = (await cancelRes.json()) as {
      success: boolean;
      data: {
        tripId: string;
        status: string;
        delayOrCancelNote: string;
        estimatedDeparture: string | null;
        notificationsSent: number;
        refundsInitiated: number;
        reservationsCancelled: number;
      };
    };

    assert.equal(cancelBody.data.tripId, tripId);
    assert.equal(cancelBody.data.status, 'Cancelled');
    assert.equal(cancelBody.data.delayOrCancelNote, 'Cancelled: Mechanical issue');
    assert.equal(cancelBody.data.estimatedDeparture, null);
    assert.equal(cancelBody.data.reservationsCancelled, 3);
    assert.equal(cancelBody.data.refundsInitiated, 1);
    assert.equal(cancelBody.data.notificationsSent, 2);

    // Check every reservation and payment in DB
    const dbReservations = await db.orm.public.Reservation.where({ tripId })
      .include('payment')
      .all();
    const byId = new Map(dbReservations.map((r) => [r.id, r]));

    assert.equal(byId.get(resPaid.id)?.status, 'Cancelled');
    assert.equal(byId.get(resPaid.id)?.lockedUntil, null);
    assert.equal(byId.get(resPaid.id)?.payment?.status, 'RefundPending');

    assert.equal(byId.get(resUnpaid.id)?.status, 'Cancelled');
    assert.equal(byId.get(resUnpaid.id)?.lockedUntil, null);
    assert.equal(byId.get(resUnpaid.id)?.payment?.status, 'Pending');

    assert.equal(byId.get(resHold.id)?.status, 'Cancelled');
    assert.equal(byId.get(resHold.id)?.lockedUntil, null);
    assert.equal(byId.get(resHold.id)?.payment?.status, 'Pending');

    assert.equal(byId.get(resAlreadyCancelled.id)?.status, 'Cancelled');
    assert.equal(byId.get(resExpired.id)?.status, 'Expired');

    // Check audit logs
    const resAudits = await db.orm.public.AuditLog.where({
      action: 'RESERVATION_CANCELLED',
    })
      .where((a) => a.entityId.in(ids.reservationIds))
      .all();
    assert.equal(resAudits.length, 3);
    const resAuditByEntity = new Map(resAudits.map((a) => [a.entityId, a]));
    assert.deepEqual(resAuditByEntity.get(resPaid.id)?.oldValue, { status: 'Confirmed' });
    assert.equal(
      (resAuditByEntity.get(resPaid.id)?.newValue as { status?: string } | null)?.status,
      'Cancelled',
    );
    assert.deepEqual(resAuditByEntity.get(resHold.id)?.oldValue, { status: 'Locked' });
    assert.equal(resAuditByEntity.has(resAlreadyCancelled.id), false);
    assert.equal(resAuditByEntity.has(resExpired.id), false);

    const tripAudit = await db.orm.public.AuditLog.where({
      entityId: tripId,
      action: 'TRIP_CANCELLED',
    }).first();
    assert.ok(tripAudit);
    assert.equal(
      (tripAudit.newValue as { reservationsCancelled?: number } | null)?.reservationsCancelled,
      3,
    );

    const refundAudits = await db.orm.public.AuditLog.where({
      action: 'PAYMENT_REFUND_INITIATED',
    })
      .where((a) => a.entityId.in(ids.paymentIds))
      .all();
    assert.equal(refundAudits.length, 1);
    assert.equal(refundAudits[0]?.entityId, payPaid.id);

    // Check SMS notifications went only to the 2 Confirmed passengers
    const sentSms = getRecentSimulatedSms();
    assert.equal(sentSms.length, 2);
    const sentRecipients = new Set(sentSms.map((m) => m.to));
    assert.equal(sentRecipients.has(paxPaid.phone), true);
    assert.equal(sentRecipients.has(paxUnpaid.phone), true);

    // Check seats, manifest, demand, and settlement do not count cancelled tickets
    const authHeaders = { authorization: `Bearer ${token}` };
    const tripsListRes = await fetch(`${baseUrl}/api/trips`, { headers: authHeaders });
    assert.equal(tripsListRes.status, 200);
    const tripsListBody = (await tripsListRes.json()) as {
      data: { trips: Array<{ id: string; bookedSeats: number; lockedSeats: number }> };
    };
    const tripSummary = tripsListBody.data.trips.find((t) => t.id === tripId);
    assert.ok(tripSummary);
    assert.equal(tripSummary.bookedSeats, 0);
    assert.equal(tripSummary.lockedSeats, 0);

    const manifestRes = await fetch(`${baseUrl}/api/trips/${tripId}/manifest`, {
      headers: authHeaders,
    });
    assert.equal(manifestRes.status, 200);
    const manifestBody = (await manifestRes.json()) as {
      data: {
        trip: { confirmedSeats: number; lockedSeats: number };
        manifest: unknown[];
      };
    };
    assert.equal(manifestBody.data.trip.confirmedSeats, 0);
    assert.equal(manifestBody.data.trip.lockedSeats, 0);
    assert.equal(manifestBody.data.manifest.length, 0);

    const demandRes = await fetch(
      `${baseUrl}/api/drivers/demand?routeId=${routeId}&date=${tripDate}`,
      {
        headers: authHeaders,
      },
    );
    assert.equal(demandRes.status, 200);
    const demandBody = (await demandRes.json()) as {
      data: { corridors: Array<{ outbound: { reservedSeats: number } }> };
    };
    assert.equal(demandBody.data.corridors[0]?.outbound.reservedSeats, 0);

    const settlementsRes = await fetch(`${baseUrl}/api/drivers/settlements`, {
      headers: authHeaders,
    });
    assert.equal(settlementsRes.status, 200);
    const settlementsBody = (await settlementsRes.json()) as {
      data: {
        summary: { totalNetPayoutEtb: number };
        settlements: Array<{ tripId: string }>;
      };
    };
    assert.equal(settlementsBody.data.summary.totalNetPayoutEtb, 0);
    assert.equal(
      settlementsBody.data.settlements.some((s) => s.tripId === tripId),
      false,
    );

    const tripSettlementRes = await fetch(
      `${baseUrl}/api/drivers/trips/${tripId}/settlement`,
      { headers: authHeaders },
    );
    assert.equal(tripSettlementRes.status, 200);
    const tripSettlementBody = (await tripSettlementRes.json()) as {
      data: { settlement: { paidPassengers: number; netDriverPayoutEtb: number } };
    };
    assert.equal(tripSettlementBody.data.settlement.paidPassengers, 0);
    assert.equal(tripSettlementBody.data.settlement.netDriverPayoutEtb, 0);
    assert.ok(driverId);
  });

  it('allows only one concurrent cancellation to succeed with 200 while the other receives 409', async () => {
    const { tripId, token } = await createDriverWithTrip(baseUrl, ids);
    const now = new Date();
    const pax = await createPassenger(ids, 'Concurrent Pax');

    const res = await db.orm.public.Reservation.create({
      tripId,
      passengerId: pax.id,
      seatNo: 1,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    ids.reservationIds.push(res.id);

    const payment = await db.orm.public.Payment.create({
      reservationId: res.id,
      amount: '220.00',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: `TX-${uid()}`,
      updatedAt: now,
    });
    ids.paymentIds.push(payment.id);

    const sendCancel = () =>
      fetch(`${baseUrl}/api/trips/${tripId}/status`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          status: 'Cancelled',
          reason: 'Concurrent cancel test',
        }),
      });

    const [r1, r2] = await Promise.all([sendCancel(), sendCancel()]);
    const responses = [r1, r2].sort((a, b) => a.status - b.status);
    assert.equal(responses[0]?.status, 200);
    assert.equal(responses[1]?.status, 409);

    const errBody = (await responses[1]?.json()) as { error: { code: string } };
    assert.equal(errBody.error.code, 'INVALID_TRIP_STATE');

    const tripAudits = await db.orm.public.AuditLog.where({
      entityId: tripId,
      action: 'TRIP_CANCELLED',
    }).all();
    assert.equal(tripAudits.length, 1);

    const refundAudits = await db.orm.public.AuditLog.where({
      entityId: payment.id,
      action: 'PAYMENT_REFUND_INITIATED',
    }).all();
    assert.equal(refundAudits.length, 1);

    assert.equal(getRecentSimulatedSms().length, 1);
  });

  it('returns success and logs without personal data when an SMS fails after commit', async () => {
    const { tripId, token } = await createDriverWithTrip(baseUrl, ids);
    const now = new Date();
    const paxFail = await createPassenger(ids, 'SecretFailName');
    const paxOk = await createPassenger(ids, 'SuccessPaxName');

    const rFail = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxFail.id,
      seatNo: 1,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    const rOk = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxOk.id,
      seatNo: 2,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    ids.reservationIds.push(rFail.id, rOk.id);

    const deliveredTo: string[] = [];
    setSmsSenderOverride(async (params) => {
      if (params.to === paxFail.phone) {
        throw new Error(`SMS gateway error for ${paxFail.phone}`);
      }
      deliveredTo.push(params.to);
      return {
        providerMessageId: `SMS-${uid()}`,
        to: params.to,
        lang: params.lang,
        message: params.message,
        delivered: true,
        mode: 'simulated',
        sentAt: new Date().toISOString(),
      };
    });

    const loggedCalls: unknown[][] = [];
    mock.method(console, 'error', (...args: unknown[]) => {
      loggedCalls.push(args);
    });

    const cancelRes = await fetch(`${baseUrl}/api/trips/${tripId}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Cancelled',
        reason: 'Road closure',
      }),
    });

    assert.equal(cancelRes.status, 200);
    const body = (await cancelRes.json()) as {
      data: {
        status: string;
        reservationsCancelled: number;
        notificationsSent: number;
      };
    };
    assert.equal(body.data.status, 'Cancelled');
    assert.equal(body.data.reservationsCancelled, 2);
    assert.equal(body.data.notificationsSent, 1);
    assert.deepEqual(deliveredTo, [paxOk.phone]);

    const serializedLogs = JSON.stringify(loggedCalls);
    assert.equal(loggedCalls.length, 1);
    assert.equal(serializedLogs.includes(paxFail.phone), false);
    assert.equal(serializedLogs.includes(paxFail.name), false);

    const updatedTrip = await db.orm.public.Trip.where({ id: tripId }).first();
    assert.equal(updatedTrip?.status, 'Cancelled');
  });

  it('cancels reservations and initiates refunds identically through USSD simulator cancellation', async () => {
    const { tripId, token } = await createDriverWithTrip(baseUrl, ids);
    const now = new Date();
    const pax = await createPassenger(ids, 'Ussd Pax');

    const resConfirmed = await db.orm.public.Reservation.create({
      tripId,
      passengerId: pax.id,
      seatNo: 1,
      bookingCode: `B-${uid()}`,
      channel: 'USSD',
      status: 'Confirmed',
      updatedAt: now,
    });
    const resHold = await db.orm.public.Reservation.create({
      tripId,
      walkInName: 'Hold Guest',
      walkInPhone: nextPhone(),
      seatNo: 2,
      bookingCode: `B-${uid()}`,
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: new Date(now.getTime() + 600_000),
      updatedAt: now,
    });
    ids.reservationIds.push(resConfirmed.id, resHold.id);

    const pay = await db.orm.public.Payment.create({
      reservationId: resConfirmed.id,
      amount: '220.00',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: `TX-${uid()}`,
      updatedAt: now,
    });
    ids.paymentIds.push(pay.id);

    const ussdRes = await fetch(`${baseUrl}/api/ussd/simulator`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        sessionId: `ussd-${uid()}`,
        text: '4*1*2*3*1',
        serviceCode: '*842*4#',
      }),
    });
    assert.equal(ussdRes.status, 200);
    const ussdBody = (await ussdRes.json()) as {
      data: { type: string; response: string };
    };
    assert.equal(ussdBody.data.type, 'END');
    assert.match(ussdBody.data.response, /Cancelled/);
    assert.match(ussdBody.data.response, /1 sent/);

    const dbConfirmed = await db.orm.public.Reservation.where({ id: resConfirmed.id })
      .include('payment')
      .first();
    const dbHold = await db.orm.public.Reservation.where({ id: resHold.id }).first();
    assert.equal(dbConfirmed?.status, 'Cancelled');
    assert.equal(dbConfirmed?.payment?.status, 'RefundPending');
    assert.equal(dbHold?.status, 'Cancelled');
    assert.equal(dbHold?.lockedUntil, null);
  });
});
