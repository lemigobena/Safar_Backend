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
import type { LanguageCode } from '../../src/utils/jwt.js';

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
  tripId: string;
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
    tripId: trip.id,
    token: loginBody.data.token,
  };
}

async function createPassenger(
  ids: TestFixtureIds,
  name: string,
  preferredLang: LanguageCode,
) {
  const now = new Date();
  const hash = await bcrypt.hash('pass123', 10);
  const passenger = await db.orm.public.Passenger.create({
    name,
    phone: nextPhone(),
    passwordHash: hash,
    preferredLang,
    isActive: true,
    updatedAt: now,
  });
  ids.passengerIds.push(passenger.id);
  return passenger;
}

describe('Trip delay reason localization integration', () => {
  let baseUrl = '';
  let server: ReturnType<typeof app.listen>;
  let ids: TestFixtureIds = makeEmptyIds();

  before(async () => {
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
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

  it('sends EN, AM, and AO passengers on the same delayed trip the delay reason in their own language without altering stored notes', async () => {
    const { tripId, token } = await createDriverWithTrip(baseUrl, ids);
    const now = new Date();

    const paxEn = await createPassenger(ids, 'English Pax', 'EN');
    const paxAm = await createPassenger(ids, 'Amharic Pax', 'AM');
    const paxAo = await createPassenger(ids, 'Oromo Pax', 'AO');

    const codeEn = `B-${uid()}`;
    const codeAm = `B-${uid()}`;
    const codeAo = `B-${uid()}`;

    const resEn = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxEn.id,
      seatNo: 1,
      bookingCode: codeEn,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    const resAm = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxAm.id,
      seatNo: 2,
      bookingCode: codeAm,
      channel: 'Web',
      status: 'Confirmed',
      updatedAt: now,
    });
    const resAo = await db.orm.public.Reservation.create({
      tripId,
      passengerId: paxAo.id,
      seatNo: 3,
      bookingCode: codeAo,
      channel: 'USSD',
      status: 'Confirmed',
      updatedAt: now,
    });
    ids.reservationIds.push(resEn.id, resAm.id, resAo.id);

    const delayRes = await fetch(`${baseUrl}/api/trips/${tripId}/status`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        status: 'Delayed',
        reason: 'Traffic / Highway',
        delayMinutes: 30,
      }),
    });
    assert.equal(delayRes.status, 200);
    const delayBody = (await delayRes.json()) as {
      success: boolean;
      data: {
        tripId: string;
        status: string;
        delayOrCancelNote: string;
        notificationsSent: number;
      };
    };

    assert.equal(delayBody.data.tripId, tripId);
    assert.equal(delayBody.data.status, 'Delayed');
    assert.equal(delayBody.data.delayOrCancelNote, 'Delayed +30m: Traffic / Highway');
    assert.equal(delayBody.data.notificationsSent, 3);

    const updatedTrip = await db.orm.public.Trip.where({ id: tripId }).first();
    assert.equal(updatedTrip?.delayOrCancelNote, 'Delayed +30m: Traffic / Highway');

    const delayAudit = await db.orm.public.AuditLog.where({
      entityId: tripId,
      action: 'TRIP_DELAY_REPORTED',
    }).first();
    assert.ok(delayAudit);
    assert.equal(
      (delayAudit.newValue as { delayOrCancelNote?: string } | null)?.delayOrCancelNote,
      'Delayed +30m: Traffic / Highway',
    );

    const sentSms = getRecentSimulatedSms();
    assert.equal(sentSms.length, 3);

    const smsEn = sentSms.find((sms) => sms.to === paxEn.phone);
    const smsAm = sentSms.find((sms) => sms.to === paxAm.phone);
    const smsAo = sentSms.find((sms) => sms.to === paxAo.phone);

    assert.ok(smsEn && smsAm && smsAo);
    assert.equal(smsEn.lang, 'EN');
    assert.equal(smsAm.lang, 'AM');
    assert.equal(smsAo.lang, 'AO');

    assert.equal(smsEn.message.includes(codeEn), true);
    assert.equal(smsEn.message.includes('Reason: Traffic / Highway.'), true);

    assert.equal(smsAm.message.includes(codeAm), true);
    assert.equal(smsAm.message.includes('ምክንያት: የትራፊክ መጨናነቅ / አውራ ጎዳና።'), true);
    assert.equal(smsAm.message.includes('Traffic / Highway'), false);

    assert.equal(smsAo.message.includes(codeAo), true);
    assert.equal(smsAo.message.includes('Sababa: Tiraafika / Daandii Guddaa.'), true);
    assert.equal(smsAo.message.includes('Traffic / Highway'), false);
  });
});
