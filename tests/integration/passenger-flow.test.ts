process.env['NODE_ENV'] = 'test';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import {
  clearRecentSimulatedSms,
  formatTicketReceiptSms,
  getRecentSimulatedSms,
} from '../../src/adapters/ussdSms.adapter.js';
import { getWebhookSecret } from '../../src/adapters/mobileMoney.adapter.js';
import { app } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { expireStaleSeatLocks } from '../../src/jobs/seatLock.job.js';
import { signAccessToken } from '../../src/utils/jwt.js';

function signWebhookBody(provider: 'TELEBIRR' | 'CBE_BIRR', rawBody: string): string {
  return crypto
    .createHmac('sha256', getWebhookSecret(provider))
    .update(rawBody, 'utf8')
    .digest('hex');
}

function uniquePhone(suffix: string): string {
  const num = String(Math.floor(10000000 + Math.random() * 89999999));
  return `+2519${num.slice(0, 6)}${suffix.slice(-2).padStart(2, '0')}`;
}

interface ApiResponse<T = any> {
  status: number;
  body: {
    success: boolean;
    data: T;
    meta?: Record<string, unknown>;
    error?: { code: string; message: string; details?: unknown };
  };
}

let server: Server;
let baseUrl = '';

const tag = crypto.randomBytes(4).toString('hex').toUpperCase();
const createdIds = {
  regionId: '',
  originStationId: '',
  destStationId: '',
  routeId: '',
  devId: '',
  regionalManagerId: '',
  stationManagerId: '',
  operatorId: '',
  driverId: '',
  vehicleId: '',
  tripId: '',
  passengerAId: '',
  passengerBId: '',
  passengerAPhone: uniquePhone('11'),
  passengerBPhone: uniquePhone('22'),
  ussdPhone: uniquePhone('33'),
  passengerAToken: '',
  passengerBToken: '',
  staffToken: '',
  confirmedReservationId: '',
  confirmedTxRef: '',
  confirmedBookingCode: '',
  confirmedQrToken: '',
  lateReservationId: '',
  lateTxRef: '',
  ussdBookingCode: '',
  tripDeparture: new Date(Date.now() + 24 * 60 * 60_000),
};

async function api<T = any>(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
    rawBody?: string;
  } = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  const hasPayload = options.rawBody !== undefined || options.body !== undefined;
  if (hasPayload && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers,
  };
  if (options.rawBody !== undefined) {
    init.body = options.rawBody;
  } else if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
  }

  const res = await fetch(`${baseUrl}${path}`, init);

  const json = (await res.json()) as ApiResponse<T>['body'];
  return { status: res.status, body: json };
}

before(async () => {
  clearRecentSimulatedSms();

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const now = new Date();
  const nextYear = new Date(Date.now() + 365 * 24 * 60 * 60_000);

  const region = await db.orm.public.Region.create({
    name: `Test Region ${tag}`,
    code: `TR-${tag}`,
    updatedAt: now,
  });
  createdIds.regionId = region.id;

  const origin = await db.orm.public.Station.create({
    name: `Test Origin Terminal ${tag}`,
    city: `AddisTest-${tag}`,
    regionId: region.id,
    updatedAt: now,
  });
  createdIds.originStationId = origin.id;

  const dest = await db.orm.public.Station.create({
    name: `Test Dest Terminal ${tag}`,
    city: `HawassaTest-${tag}`,
    regionId: region.id,
    updatedAt: now,
  });
  createdIds.destStationId = dest.id;

  const route = await db.orm.public.Route.create({
    originStationId: origin.id,
    destinationStationId: dest.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });
  createdIds.routeId = route.id;

  const dev = await db.orm.public.Developer.create({
    name: `Test Dev ${tag}`,
    phone: uniquePhone('41'),
    email: `dev-${tag}@safar.test`,
    passwordHash: 'not-used',
    updatedAt: now,
  });
  createdIds.devId = dev.id;

  const regional = await db.orm.public.RegionalManager.create({
    name: `Test Regional ${tag}`,
    phone: uniquePhone('42'),
    email: `reg-${tag}@safar.test`,
    passwordHash: 'not-used',
    regionId: region.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  createdIds.regionalManagerId = regional.id;

  const stationMgr = await db.orm.public.StationManager.create({
    name: `Test StationMgr ${tag}`,
    phone: uniquePhone('43'),
    email: `sm-${tag}@safar.test`,
    passwordHash: 'not-used',
    stationId: origin.id,
    registeredByRegionalId: regional.id,
    updatedAt: now,
  });
  createdIds.stationManagerId = stationMgr.id;

  const operator = await db.orm.public.StationOperator.create({
    name: `Test Operator ${tag}`,
    phone: uniquePhone('44'),
    email: `op-${tag}@safar.test`,
    passwordHash: 'not-used',
    assignedStationId: origin.id,
    registeredByManagerId: stationMgr.id,
    updatedAt: now,
  });
  createdIds.operatorId = operator.id;

  const driver = await db.orm.public.Driver.create({
    name: `Test Driver ${tag}`,
    phone: uniquePhone('45'),
    passwordHash: 'not-used',
    nationalId: `NID-${tag}`,
    licenseNo: `LIC-${tag}`,
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    updatedAt: now,
  });
  createdIds.driverId = driver.id;

  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: `AA-T-${tag}`,
    seatCapacity: 12,
    permitExpiry: nextYear,
    driverId: driver.id,
    updatedAt: now,
  });
  createdIds.vehicleId = vehicle.id;

  const trip = await db.orm.public.Trip.create({
    routeId: route.id,
    stationId: origin.id,
    driverId: driver.id,
    vehicleId: vehicle.id,
    plannedDeparture: createdIds.tripDeparture,
    status: 'Boarding',
    updatedAt: now,
  });
  createdIds.tripId = trip.id;

  createdIds.staffToken = signAccessToken({
    sub: operator.id,
    role: 'STATION_OPERATOR',
    phone: operator.phone,
    preferredLang: 'EN',
    name: operator.name,
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Clean up test domain rows in FK order; keep AuditLog append-only.
  if (createdIds.tripId) {
    const tripReservations = await db.orm.public.Reservation.where({
      tripId: createdIds.tripId,
    }).all();

    for (const r of tripReservations) {
      await db.orm.public.Payment.where({ reservationId: r.id }).deleteAll();
    }
    await db.orm.public.Reservation.where({ tripId: createdIds.tripId }).deleteAll();
    await db.orm.public.Trip.where({ id: createdIds.tripId }).delete();
  }

  if (createdIds.vehicleId) await db.orm.public.Vehicle.where({ id: createdIds.vehicleId }).delete();
  if (createdIds.driverId) await db.orm.public.Driver.where({ id: createdIds.driverId }).delete();
  if (createdIds.operatorId) {
    await db.orm.public.StationOperator.where({ id: createdIds.operatorId }).delete();
  }
  if (createdIds.stationManagerId) {
    await db.orm.public.StationManager.where({ id: createdIds.stationManagerId }).delete();
  }
  if (createdIds.regionalManagerId) {
    await db.orm.public.RegionalManager.where({ id: createdIds.regionalManagerId }).delete();
  }
  if (createdIds.devId) await db.orm.public.Developer.where({ id: createdIds.devId }).delete();
  if (createdIds.routeId) {
    await db.orm.public.TripRequest.where({ routeId: createdIds.routeId }).deleteAll();
  }
  if (createdIds.routeId) await db.orm.public.Route.where({ id: createdIds.routeId }).delete();
  if (createdIds.destStationId) {
    await db.orm.public.Station.where({ id: createdIds.destStationId }).delete();
  }
  if (createdIds.originStationId) {
    await db.orm.public.Station.where({ id: createdIds.originStationId }).delete();
  }
  if (createdIds.regionId) await db.orm.public.Region.where({ id: createdIds.regionId }).delete();

  if (createdIds.passengerAId) {
    await db.orm.public.Passenger.where({ id: createdIds.passengerAId }).delete();
  }
  if (createdIds.passengerBId) {
    await db.orm.public.Passenger.where({ id: createdIds.passengerBId }).delete();
  }

  await db.close();
});

describe('API-160 Integration Tests', () => {
  it('registers passengers, enforces Zod validation, duplicate 409, and logs in', async () => {
    const bad = await api('/api/passengers/register', {
      method: 'POST',
      body: { name: 'A', phone: '123', password: 'short' },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error?.code, 'VALIDATION_ERROR');

    const regA = await api('/api/passengers/register', {
      method: 'POST',
      body: {
        name: 'Abebe Kebede',
        phone: createdIds.passengerAPhone,
        password: 'StrongPassword123',
        preferredLang: 'AM',
      },
    });
    assert.equal(regA.status, 201);
    assert.equal(regA.body.data.role, 'PASSENGER');
    assert.equal(regA.body.data.passenger.passwordHash, undefined);
    createdIds.passengerAId = regA.body.data.passenger.id;
    createdIds.passengerAToken = regA.body.data.token;

    const dup = await api('/api/passengers/register', {
      method: 'POST',
      body: {
        name: 'Duplicate User',
        phone: createdIds.passengerAPhone,
        password: 'StrongPassword123',
      },
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error?.code, 'PHONE_ALREADY_REGISTERED');

    const regB = await api('/api/passengers/register', {
      method: 'POST',
      body: {
        name: 'Chaltu Lemma',
        phone: createdIds.passengerBPhone,
        password: 'StrongPassword123',
        preferredLang: 'AO',
      },
    });
    assert.equal(regB.status, 201);
    createdIds.passengerBId = regB.body.data.passenger.id;
    createdIds.passengerBToken = regB.body.data.token;

    const loginOk = await api('/api/auth/login', {
      method: 'POST',
      body: { phone: createdIds.passengerAPhone, password: 'StrongPassword123' },
    });
    assert.equal(loginOk.status, 200);
    assert.ok(loginOk.body.data.token);

    const loginBad = await api('/api/auth/login', {
      method: 'POST',
      body: { phone: createdIds.passengerAPhone, password: 'WrongPassword!' },
    });
    assert.equal(loginBad.status, 401);
  });

  it('enforces PASSENGER RBAC boundaries across protected routes', async () => {
    const noAuth = await api('/api/passengers/tickets');
    assert.equal(noAuth.status, 401);

    const staffHold = await api('/api/reservations/hold', {
      method: 'POST',
      token: createdIds.staffToken,
      body: { tripId: createdIds.tripId, seatNo: 1 },
    });
    assert.equal(staffHold.status, 403);
    assert.equal(staffHold.body.error?.code, 'ROLE_FORBIDDEN');

    const staffTickets = await api('/api/passengers/tickets', {
      token: createdIds.staffToken,
    });
    assert.equal(staffTickets.status, 403);
  });

  it('searches trips, serves 2+2 seat map, and prevents concurrent double-booking (409)', async () => {
    const search = await api(
      `/api/passengers/trips?origin=${encodeURIComponent(`AddisTest-${tag}`)}`,
    );
    assert.equal(search.status, 200);
    assert.equal(search.body.data.length, 1);
    assert.equal(search.body.data[0].id, createdIds.tripId);
    assert.equal(search.body.data[0].availableSeats, 12);
    assert.equal(search.body.data[0].fareEtb, 650);

    const invalidSeat = await api('/api/reservations/hold', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: { tripId: createdIds.tripId, seatNo: 99 },
    });
    assert.equal(invalidSeat.status, 400);
    assert.equal(invalidSeat.body.error?.code, 'INVALID_SEAT_NUMBER');

    const [hold1, hold2] = await Promise.all([
      api('/api/reservations/hold', {
        method: 'POST',
        token: createdIds.passengerAToken,
        body: { tripId: createdIds.tripId, seatNo: 3 },
      }),
      api('/api/reservations/hold', {
        method: 'POST',
        token: createdIds.passengerBToken,
        body: { tripId: createdIds.tripId, seatNo: 3 },
      }),
    ]);

    const statuses = [hold1.status, hold2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const winner = hold1.status === 201 ? hold1 : hold2;
    const winnerToken =
      hold1.status === 201 ? createdIds.passengerAToken : createdIds.passengerBToken;
    const loserToken =
      hold1.status === 201 ? createdIds.passengerBToken : createdIds.passengerAToken;

    const heldId = winner.body.data.reservation.id as string;

    // Cross-passenger release isolation -> 403
    const hijackRelease = await api('/api/reservations/release', {
      method: 'DELETE',
      token: loserToken,
      body: { reservationId: heldId },
    });
    assert.equal(hijackRelease.status, 403);

    // Seat map shows seat 3 locked, isMine=true for holder and false for other passenger
    const mapForWinner = await api(`/api/trips/${createdIds.tripId}/seats`, {
      token: winnerToken,
    });
    assert.equal(mapForWinner.status, 200);
    assert.equal(mapForWinner.body.data.layout.type, '2+2');
    const seat3Winner = mapForWinner.body.data.seats.find((s: any) => s.seatNo === 3);
    assert.equal(seat3Winner.status, 'locked');
    assert.equal(seat3Winner.isMine, true);

    const mapForLoser = await api(`/api/trips/${createdIds.tripId}/seats`, {
      token: loserToken,
    });
    const seat3Loser = mapForLoser.body.data.seats.find((s: any) => s.seatNo === 3);
    assert.equal(seat3Loser.status, 'locked');
    assert.equal(seat3Loser.isMine, false);

    // Release is idempotent
    const rel1 = await api('/api/reservations/release', {
      method: 'DELETE',
      token: winnerToken,
      body: { reservationId: heldId },
    });
    assert.equal(rel1.status, 200);
    assert.equal(rel1.body.data.alreadyReleased, false);

    const rel2 = await api('/api/reservations/release', {
      method: 'DELETE',
      token: winnerToken,
      body: { reservationId: heldId },
    });
    assert.equal(rel2.status, 200);
    assert.equal(rel2.body.data.alreadyReleased, true);
  });

  it('blocks PAY_AT_STATION / OperatorCash and enforces 410 Gone on expired locks + sweeper job', async () => {
    const holdA = await api('/api/reservations/hold', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: { tripId: createdIds.tripId, seatNo: 5 },
    });
    assert.equal(holdA.status, 201);
    const resId = holdA.body.data.reservation.id as string;

    for (const blockedMethod of ['PAY_AT_STATION', 'OperatorCash']) {
      const blocked = await api('/api/payments/initiate', {
        method: 'POST',
        token: createdIds.passengerAToken,
        body: {
          reservationId: resId,
          provider: 'TELEBIRR',
          method: blockedMethod,
        },
      });
      assert.equal(blocked.status, 403);
      assert.equal(blocked.body.error?.code, 'PAY_AT_STATION_NOT_ALLOWED');
    }

    // Force lock expiration -> release returns 410 Gone
    const past = new Date(Date.now() - 60_000);
    await db.orm.public.Reservation.where({ id: resId }).update({
      lockedUntil: past,
      updatedAt: new Date(),
    });

    const releaseExpired = await api(`/api/reservations/release/${resId}`, {
      method: 'DELETE',
      token: createdIds.passengerAToken,
    });
    assert.equal(releaseExpired.status, 410);
    assert.equal(releaseExpired.body.error?.code, 'RESERVATION_LOCK_EXPIRED');

    // Create another hold and let the background sweeper expire it
    const holdSweeper = await api('/api/reservations/hold', {
      method: 'POST',
      token: createdIds.passengerBToken,
      body: { tripId: createdIds.tripId, seatNo: 6 },
    });
    assert.equal(holdSweeper.status, 201);
    const sweeperResId = holdSweeper.body.data.reservation.id as string;

    await db.orm.public.Reservation.where({ id: sweeperResId }).update({
      lockedUntil: past,
      updatedAt: new Date(),
    });

    const sweepResult = await expireStaleSeatLocks();
    assert.ok(sweepResult.expiredIds.includes(sweeperResId));

    const payExpired = await api('/api/payments/initiate', {
      method: 'POST',
      token: createdIds.passengerBToken,
      body: {
        reservationId: sweeperResId,
        provider: 'CBE_BIRR',
        method: 'MobileMoney',
      },
    });
    assert.equal(payExpired.status, 410);
    assert.equal(payExpired.body.error?.code, 'RESERVATION_LOCK_EXPIRED');
  });

  it('enforces Mobile Money webhook HMAC signature, amount match, strict idempotency, and signed QR tickets', async () => {
    clearRecentSimulatedSms();

    const hold = await api('/api/reservations/hold', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: { tripId: createdIds.tripId, seatNo: 7 },
    });
    assert.equal(hold.status, 201);
    createdIds.confirmedReservationId = hold.body.data.reservation.id;
    createdIds.confirmedBookingCode = hold.body.data.reservation.bookingCode;

    // Cross-passenger initiate rejected
    const crossPay = await api('/api/payments/initiate', {
      method: 'POST',
      token: createdIds.passengerBToken,
      body: {
        reservationId: createdIds.confirmedReservationId,
        provider: 'TELEBIRR',
        method: 'MobileMoney',
      },
    });
    assert.equal(crossPay.status, 403);

    const init = await api('/api/payments/initiate', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: {
        reservationId: createdIds.confirmedReservationId,
        provider: 'TELEBIRR',
        method: 'MobileMoney',
      },
    });
    assert.equal(init.status, 201);
    assert.equal(init.body.data.payment.amountEtb, 650);
    createdIds.confirmedTxRef = init.body.data.payment.txRef;

    // Re-initiate returns the same Pending txRef
    const initAgain = await api('/api/payments/initiate', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: {
        reservationId: createdIds.confirmedReservationId,
        provider: 'TELEBIRR',
        method: 'MobileMoney',
      },
    });
    assert.equal(initAgain.status, 201);
    assert.equal(initAgain.body.data.payment.txRef, createdIds.confirmedTxRef);
    assert.equal(initAgain.body.data.payment.reused, true);

    // Invalid signature -> 401
    const badSigBody = JSON.stringify({
      txRef: createdIds.confirmedTxRef,
      status: 'PAID',
      amount: 650,
    });
    const badSig = await api('/api/payments/webhook/telebirr', {
      method: 'POST',
      rawBody: badSigBody,
      headers: { 'x-signature': 'deadbeef' },
    });
    assert.equal(badSig.status, 401);

    // Amount mismatch -> 400
    const mismatchBody = JSON.stringify({
      txRef: createdIds.confirmedTxRef,
      status: 'PAID',
      amount: 100,
    });
    const mismatch = await api('/api/payments/webhook/telebirr', {
      method: 'POST',
      rawBody: mismatchBody,
      headers: { 'x-signature': signWebhookBody('TELEBIRR', mismatchBody) },
    });
    assert.equal(mismatch.status, 400);
    assert.equal(mismatch.body.error?.code, 'AMOUNT_MISMATCH');

    // Valid PAID webhook -> confirms payment & reservation + sends 1 Amharic SMS
    const validBody = JSON.stringify({
      txRef: createdIds.confirmedTxRef,
      providerRef: 'TB-INT-001',
      status: 'PAID',
      amount: 650,
      currency: 'ETB',
    });
    const validSig = signWebhookBody('TELEBIRR', validBody);

    const wh1 = await api('/api/payments/webhook/telebirr', {
      method: 'POST',
      rawBody: validBody,
      headers: { 'x-signature': validSig },
    });
    assert.equal(wh1.status, 200);
    assert.equal(wh1.body.data.idempotent, false);
    assert.equal(wh1.body.data.paymentStatus, 'Paid');
    assert.equal(wh1.body.data.reservationStatus, 'Confirmed');

    // Duplicate replay -> 200 idempotent: true, no second SMS
    const wh2 = await api('/api/payments/webhook/telebirr', {
      method: 'POST',
      rawBody: validBody,
      headers: { 'x-signature': validSig },
    });
    assert.equal(wh2.status, 200);
    assert.equal(wh2.body.data.idempotent, true);
    assert.equal(wh2.body.data.paymentStatus, 'Paid');

    const sentSms = getRecentSimulatedSms();
    assert.equal(sentSms.length, 1);
    assert.equal(sentSms[0]?.lang, 'AM');

    // Release confirmed reservation -> 409
    const releaseConfirmed = await api(
      `/api/reservations/release/${createdIds.confirmedReservationId}`,
      {
        method: 'DELETE',
        token: createdIds.passengerAToken,
      },
    );
    assert.equal(releaseConfirmed.status, 409);

    // Cross-passenger payment status read -> 403
    const crossStatus = await api(`/api/payments/${createdIds.confirmedTxRef}/status`, {
      token: createdIds.passengerBToken,
    });
    assert.equal(crossStatus.status, 403);

    // Signed QR ticket listing & verification
    const ticketsRes = await api('/api/passengers/tickets', {
      token: createdIds.passengerAToken,
    });
    assert.equal(ticketsRes.status, 200);
    const ticket = ticketsRes.body.data.find(
      (t: any) => t.reservationId === createdIds.confirmedReservationId,
    );
    assert.ok(ticket);
    assert.ok(ticket.qr?.token);
    createdIds.confirmedQrToken = ticket.qr.token;

    const verifyOk = await api('/api/passengers/tickets/verify', {
      method: 'POST',
      body: { token: createdIds.confirmedQrToken },
    });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.body.data.valid, true);

    const verifyTampered = await api('/api/passengers/tickets/verify', {
      method: 'POST',
      body: { token: `${createdIds.confirmedQrToken}x` },
    });
    assert.equal(verifyTampered.status, 200);
    assert.equal(verifyTampered.body.data.valid, false);
  });

  it('marks late post-expiry CBE Birr payment as RefundPending', async () => {
    const hold = await api('/api/reservations/hold', {
      method: 'POST',
      token: createdIds.passengerBToken,
      body: { tripId: createdIds.tripId, seatNo: 8 },
    });
    assert.equal(hold.status, 201);
    createdIds.lateReservationId = hold.body.data.reservation.id;

    const init = await api('/api/payments/initiate', {
      method: 'POST',
      token: createdIds.passengerBToken,
      body: {
        reservationId: createdIds.lateReservationId,
        provider: 'CBE_BIRR',
        method: 'MobileMoney',
      },
    });
    assert.equal(init.status, 201);
    createdIds.lateTxRef = init.body.data.payment.txRef;

    // Expire lock BEFORE webhook arrives
    await db.orm.public.Reservation.where({ id: createdIds.lateReservationId }).update({
      lockedUntil: new Date(Date.now() - 60_000),
      updatedAt: new Date(),
    });

    const lateBody = JSON.stringify({
      txRef: createdIds.lateTxRef,
      providerRef: 'CBE-LATE-001',
      status: 'PAID',
      amount: 650,
    });
    const lateWh = await api('/api/payments/webhook/cbe-birr', {
      method: 'POST',
      rawBody: lateBody,
      headers: { 'x-signature': signWebhookBody('CBE_BIRR', lateBody) },
    });
    assert.equal(lateWh.status, 200);
    assert.equal(lateWh.body.data.paymentStatus, 'RefundPending');
    assert.equal(lateWh.body.data.reservationStatus, 'Expired');
  });

  it('supports *842# USSD trip search, booking, check, cancel, and EN/AM/AO SMS formatting', async () => {
    clearRecentSimulatedSms();
    const ussdGatewayHeaders = {
      'x-ussd-gateway-secret': process.env['USSD_GATEWAY_SECRET'] ?? '',
    };

    const step0 = await api('/api/ussd', {
      method: 'POST',
      headers: ussdGatewayHeaders,
      body: { sessionId: 'S-1', phoneNumber: createdIds.ussdPhone, text: '' },
    });
    assert.equal(step0.status, 200);
    assert.equal(step0.body.data.type, 'CON');

    const step1 = await api('/api/ussd', {
      method: 'POST',
      headers: ussdGatewayHeaders,
      body: { sessionId: 'S-1', phoneNumber: createdIds.ussdPhone, text: '1' },
    });
    assert.equal(step1.body.data.type, 'CON');

    const routesMenu = await api('/api/ussd', {
      method: 'POST',
      headers: ussdGatewayHeaders,
      body: { sessionId: 'S-1', phoneNumber: createdIds.ussdPhone, text: '1*1' },
    });
    assert.equal(routesMenu.body.data.type, 'CON');
    const routeLines = (routesMenu.body.data.response as string).split('\n').slice(1);
    const routeIdx = routeLines.findIndex((line) => line.includes(`AddisTest-${tag}`));
    assert.ok(routeIdx >= 0, 'Expected test route in *842# USSD menu');
    const routeChoice = routeIdx + 1;

    const bookRes = await api('/api/ussd', {
      method: 'POST',
      headers: ussdGatewayHeaders,
      body: {
        sessionId: 'S-1',
        phoneNumber: createdIds.ussdPhone,
        text: `1*1*${routeChoice}*1`,
      },
    });
    assert.equal(bookRes.status, 200);
    assert.equal(bookRes.body.data.type, 'END');
    assert.ok(bookRes.body.data.bookingCode);
    createdIds.ussdBookingCode = bookRes.body.data.bookingCode;

    const checkRes = await api('/api/ussd', {
      method: 'POST',
      headers: ussdGatewayHeaders,
      body: {
        sessionId: 'S-2',
        phoneNumber: createdIds.ussdPhone,
        text: `1*2*${createdIds.ussdBookingCode}`,
      },
    });
    assert.equal(checkRes.body.data.type, 'END');
    assert.match(checkRes.body.data.response, /Locked/);

    const cancelRes = await api('/api/ussd', {
      method: 'POST',
      headers: ussdGatewayHeaders,
      body: {
        sessionId: 'S-3',
        phoneNumber: createdIds.ussdPhone,
        text: `1*3*${createdIds.ussdBookingCode}`,
      },
    });
    assert.equal(cancelRes.body.data.type, 'END');
    assert.match(cancelRes.body.data.response, /released/i);

    for (const lang of ['EN', 'AM', 'AO'] as const) {
      const sms = formatTicketReceiptSms({
        lang,
        kind: 'CONFIRMED',
        bookingCode: 'SFR-TEST99',
        origin: 'Addis Ababa',
        destination: 'Hawassa',
        plannedDeparture: createdIds.tripDeparture,
        seatNo: 4,
        amountEtb: 650,
        plateNo: 'AA-3-48210',
      });
      assert.ok(sms.includes('SFR-TEST99'));
      assert.ok(sms.includes('650'));
    }
  });

  it('supports active routes, passenger trip requests (demand signal), and read-only refund tracking', async () => {
    const routesRes = await api('/api/passengers/routes');
    assert.equal(routesRes.status, 200);
    assert.ok(routesRes.body.data.some((r: any) => r.id === createdIds.routeId));

    const todayEat = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const tomorrowDate = new Date(Date.now() + (24 + 3) * 60 * 60 * 1000).toISOString().slice(0, 10);
    const tooFarDate = new Date(Date.now() + (3 * 24 + 3) * 60 * 60 * 1000).toISOString().slice(0, 10);

    const staffReq = await api('/api/passengers/trip-requests', {
      method: 'POST',
      token: createdIds.staffToken,
      body: {
        routeId: createdIds.routeId,
        requestedDate: tomorrowDate,
        timeWindow: '08-10',
        seatsRequested: 2,
      },
    });
    assert.equal(staffReq.status, 403);

    const pastReq = await api('/api/passengers/trip-requests', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: {
        routeId: createdIds.routeId,
        requestedDate: '2020-01-01',
        seatsRequested: 1,
      },
    });
    assert.equal(pastReq.status, 400);
    assert.equal(pastReq.body.error?.code, 'INVALID_REQUEST_DATE');

    const tooFarReq = await api('/api/passengers/trip-requests', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: {
        routeId: createdIds.routeId,
        requestedDate: tooFarDate,
        timeWindow: '08-10',
        seatsRequested: 1,
      },
    });
    assert.equal(tooFarReq.status, 400);
    assert.equal(tooFarReq.body.error?.code, 'INVALID_REQUEST_DATE');

    const createdReq = await api('/api/passengers/trip-requests', {
      method: 'POST',
      token: createdIds.passengerAToken,
      body: {
        routeId: createdIds.routeId,
        requestedDate: tomorrowDate,
        timeWindow: '08-10',
        seatsRequested: 2,
        channel: 'Mobile',
      },
    });
    assert.equal(createdReq.status, 201);
    assert.equal(createdReq.body.data.status, 'Pending');
    assert.equal(createdReq.body.data.seatsRequested, 2);
    assert.equal(createdReq.body.data.requestedDateEat, tomorrowDate);
    assert.equal(createdReq.body.data.timeWindow?.key, '08-10');
    assert.ok(todayEat <= tomorrowDate);

    const listMine = await api('/api/passengers/trip-requests', {
      token: createdIds.passengerAToken,
    });
    assert.equal(listMine.status, 200);
    const foundMine = listMine.body.data.find((r: any) => r.id === createdReq.body.data.id);
    assert.ok(foundMine);
    assert.equal(foundMine.timeWindow?.key, '08-10');

    const demandRes = await api(
      `/api/passengers/demand?date=${tomorrowDate}&timeWindow=08-10`,
    );
    assert.equal(demandRes.status, 200);
    const demandBucket = demandRes.body.data.find(
      (d: any) =>
        d.routeId === createdIds.routeId &&
        d.dateEat === tomorrowDate &&
        d.timeWindow?.key === '08-10',
    );
    assert.ok(demandBucket, 'Expected aggregated demand bucket for tomorrow 08-10');
    assert.ok(demandBucket.totalSeatsRequested >= 2);
    assert.ok(demandBucket.requestCount >= 1);
    assert.equal('passengerId' in demandBucket, false);
    assert.equal('phone' in demandBucket, false);

    const refundsB = await api('/api/payments/refunds', {
      token: createdIds.passengerBToken,
    });
    assert.equal(refundsB.status, 200);
    const refund = refundsB.body.data.find((r: any) => r.txRef === createdIds.lateTxRef);
    assert.ok(refund, 'Expected late RefundPending payment in /api/payments/refunds');
    assert.equal(refund.status, 'RefundPending');
    assert.equal(refund.step, 2);
    assert.equal(refund.steps.length, 3);

    // Cross-passenger isolation: Passenger A does not see Passenger B's refund
    const refundsA = await api('/api/payments/refunds', {
      token: createdIds.passengerAToken,
    });
    assert.equal(refundsA.status, 200);
    assert.equal(
      refundsA.body.data.some((r: any) => r.txRef === createdIds.lateTxRef),
      false,
    );
  });

  it('records append-only AuditLog entries for all critical state mutations', async () => {
    const logs = await db.orm.public.AuditLog.where({
      entityId: createdIds.confirmedReservationId,
    }).all();

    const actions = new Set(logs.map((l) => l.action));
    assert.ok(actions.has('RESERVATION_HELD'));
    assert.ok(actions.has('RESERVATION_CONFIRMED'));

    const allPassengerLogs = await db.orm.public.AuditLog.where({
      entityId: createdIds.passengerAId,
    }).all();
    const pActions = new Set(allPassengerLogs.map((l) => l.action));
    assert.ok(pActions.has('PASSENGER_REGISTERED'));
    assert.ok(pActions.has('PASSENGER_LOGGED_IN'));
  });
});
