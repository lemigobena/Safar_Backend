import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const BASE_URL = process.env['SMOKE_BASE_URL'] ?? `http://127.0.0.1:${process.env['PORT'] ?? '3000'}`;
const TELEBIRR_SECRET = process.env['TELEBIRR_WEBHOOK_SECRET'] ?? 'dev-telebirr-webhook-secret';

function signBody(rawBody: string): string {
  return crypto.createHmac('sha256', TELEBIRR_SECRET).update(rawBody, 'utf8').digest('hex');
}

async function req<T = any>(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; json: { success: boolean; data: T; error?: { code: string; message: string } } }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if ((options.body !== undefined || options.rawBody !== undefined) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const init: RequestInit = { method: options.method ?? 'GET', headers };
  if (options.rawBody !== undefined) init.body = options.rawBody;
  else if (options.body !== undefined) init.body = JSON.stringify(options.body);

  const res = await fetch(`${BASE_URL}${path}`, init);
  const json = (await res.json()) as {
    success: boolean;
    data: T;
    error?: { code: string; message: string };
  };
  return { status: res.status, json };
}

async function main() {
  const rand = String(Math.floor(10000000 + Math.random() * 89999999));
  const passengerPhone = `+2519${rand}`;
  const ussdPhone = `+2517${rand}`;

  console.log(`Running E2E Passenger + *842# USSD smoke test against ${BASE_URL}...`);

  // 1. Health
  const health = await req('/health');
  assert.equal(health.status, 200);
  console.log('  [OK] 1. Health check passed');

  // 2. Register & Login
  const reg = await req('/api/passengers/register', {
    method: 'POST',
    body: {
      name: 'Smoke Test Passenger',
      phone: passengerPhone,
      password: 'SmokePassword123',
      preferredLang: 'EN',
    },
  });
  assert.equal(reg.status, 201);
  const login = await req('/api/auth/login', {
    method: 'POST',
    body: { phone: passengerPhone, password: 'SmokePassword123' },
  });
  assert.equal(login.status, 200);
  const token = login.json.data.token as string;
  console.log(`  [OK] 2. Register & Login passed (${passengerPhone})`);

  // 3. Search Trips
  const trips = await req('/api/passengers/trips?origin=Addis');
  assert.equal(trips.status, 200);
  assert.ok(trips.json.data.length > 0, 'Expected at least 1 seeded trip');
  const trip = trips.json.data[0];
  console.log(`  [OK] 3. Trip search passed (${trip.origin} -> ${trip.destination}, ${trip.fareEtb} ETB)`);

  // 4. Seat Map (find first available seat)
  const seatMap = await req(`/api/trips/${trip.id}/seats`, { token });
  assert.equal(seatMap.status, 200);
  assert.equal(seatMap.json.data.layout.type, '2+2');
  const freeSeat = seatMap.json.data.seats.find((s: any) => s.status === 'available');
  assert.ok(freeSeat, 'Expected at least 1 free seat');
  console.log(`  [OK] 4. 2+2 seat map loaded (free seat #${freeSeat.seatNo})`);

  // 5. Hold Seat (10m TTL)
  const hold = await req('/api/reservations/hold', {
    method: 'POST',
    token,
    body: { tripId: trip.id, seatNo: freeSeat.seatNo },
  });
  assert.equal(hold.status, 201);
  const reservationId = hold.json.data.reservation.id as string;
  const bookingCode = hold.json.data.reservation.bookingCode as string;
  console.log(`  [OK] 5. Seat held (${bookingCode}, seat #${freeSeat.seatNo})`);

  // 6. Block PAY_AT_STATION
  const blocked = await req('/api/payments/initiate', {
    method: 'POST',
    token,
    body: { reservationId, provider: 'TELEBIRR', method: 'PAY_AT_STATION' },
  });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.error?.code, 'PAY_AT_STATION_NOT_ALLOWED');
  console.log('  [OK] 6. PAY_AT_STATION blocked (403)');

  // 7. Initiate MobileMoney (Telebirr)
  const initPay = await req('/api/payments/initiate', {
    method: 'POST',
    token,
    body: { reservationId, provider: 'TELEBIRR', method: 'MobileMoney' },
  });
  assert.equal(initPay.status, 201);
  const txRef = initPay.json.data.payment.txRef as string;
  const fareEtb = initPay.json.data.payment.amountEtb as number;
  console.log(`  [OK] 7. Payment initiated (${txRef}, ${fareEtb} ETB)`);

  // 8. Signed Webhook + Idempotency replay
  const rawWh = JSON.stringify({
    txRef,
    providerRef: `TB-SMOKE-${rand}`,
    status: 'PAID',
    amount: fareEtb,
    currency: 'ETB',
  });
  const sig = signBody(rawWh);
  const wh1 = await req('/api/payments/webhook/telebirr', {
    method: 'POST',
    rawBody: rawWh,
    headers: { 'x-signature': sig },
  });
  assert.equal(wh1.status, 200);
  assert.equal(wh1.json.data.paymentStatus, 'Paid');
  assert.equal(wh1.json.data.reservationStatus, 'Confirmed');

  const wh2 = await req('/api/payments/webhook/telebirr', {
    method: 'POST',
    rawBody: rawWh,
    headers: { 'x-signature': sig },
  });
  assert.equal(wh2.status, 200);
  assert.equal(wh2.json.data.idempotent, true);
  console.log('  [OK] 8. Webhook confirmation & idempotent replay passed');

  // 9. Signed QR Ticket & Verification
  const tickets = await req('/api/passengers/tickets', { token });
  assert.equal(tickets.status, 200);
  const myTicket = tickets.json.data.find((t: any) => t.bookingCode === bookingCode);
  assert.ok(myTicket?.qr?.token, 'Expected signed QR token');

  const verifyOk = await req('/api/passengers/tickets/verify', {
    method: 'POST',
    body: { token: myTicket.qr.token },
  });
  assert.equal(verifyOk.status, 200);
  assert.equal(verifyOk.json.data.valid, true);
  console.log('  [OK] 9. Signed QR ticket issued & verified');

  // 10. *842# USSD Fallback (menu -> hold -> check -> cancel)
  const ussdWelcome = await req('/api/ussd', {
    method: 'POST',
    body: { sessionId: `SMK-${rand}`, phoneNumber: ussdPhone, text: '' },
  });
  assert.equal(ussdWelcome.json.data.type, 'CON');

  const ussdBook = await req('/api/ussd', {
    method: 'POST',
    body: { sessionId: `SMK-${rand}`, phoneNumber: ussdPhone, text: '2*1*1*1' },
  });
  assert.equal(ussdBook.status, 200);
  assert.equal(ussdBook.json.data.type, 'END');
  const ussdCode = ussdBook.json.data.bookingCode as string;
  assert.ok(ussdCode);

  const ussdCheck = await req('/api/ussd', {
    method: 'POST',
    body: { sessionId: `SMK-${rand}`, phoneNumber: ussdPhone, text: `2*2*${ussdCode}` },
  });
  assert.equal(ussdCheck.status, 200);
  assert.equal(ussdCheck.json.data.type, 'END');

  const ussdCancel = await req('/api/ussd', {
    method: 'POST',
    body: { sessionId: `SMK-${rand}`, phoneNumber: ussdPhone, text: `2*3*${ussdCode}` },
  });
  assert.equal(ussdCancel.status, 200);
  assert.equal(ussdCancel.json.data.type, 'END');
  console.log(`  [OK] 10. *842# USSD AM flow passed (hold -> check -> cancel ${ussdCode})`);

  console.log('\nALL 10 E2E SMOKE CHECKS PASSED!');
}

main().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exitCode = 1;
});
