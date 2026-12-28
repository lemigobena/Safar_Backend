process.env['NODE_ENV'] = 'test';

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
import { USSD_STRINGS } from '../../src/adapters/ussdTexts.js';
import { runDriverMenu } from '../../src/adapters/ussdDriverMenu.js';
import { app } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import {
  addDaysToEthiopianDate,
  EAT_OFFSET_MS,
  ethiopianDateHourToInstant,
  getEthiopianDate,
} from '../../src/utils/ethiopianTime.js';
import { calculateTripDurationMs } from '../../src/utils/tripDuration.js';
import { resetUssdIdempotencyStore } from '../../src/utils/ussdIdempotency.js';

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
  return `+2517${phoneBase}${String(phoneSeq).padStart(2, '0')}`;
}

function uid(): string {
  return crypto.randomUUID().slice(0, 8);
}

function formatShortEat(instant: Date): string {
  const shifted = new Date(instant.getTime() + EAT_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${min}`;
}

function toDdMm(dateStr: string): string {
  const [, mm, dd] = dateStr.split('-');
  assert.ok(dd && mm);
  return `${dd}${mm}`;
}

async function cleanupFixtures(ids: TestFixtureIds): Promise<void> {
  const driverTrips =
    ids.driverIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.driverId.in(ids.driverIds)).all()
      : [];
  const vehicleTrips =
    ids.vehicleIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.vehicleId.in(ids.vehicleIds)).all()
      : [];
  const routeTrips =
    ids.routeIds.length > 0
      ? await db.orm.public.Trip.where((t) => t.routeId.in(ids.routeIds)).all()
      : [];

  const allTripIds = Array.from(
    new Set([
      ...ids.tripIds,
      ...driverTrips.map((t) => t.id),
      ...vehicleTrips.map((t) => t.id),
      ...routeTrips.map((t) => t.id),
    ]),
  );

  const dynamicReservations =
    allTripIds.length > 0
      ? await db.orm.public.Reservation.where((r) => r.tripId.in(allTripIds)).all()
      : [];
  const allReservationIds = Array.from(
    new Set([...ids.reservationIds, ...dynamicReservations.map((r) => r.id)]),
  );

  const auditEntities = [
    ...ids.driverIds,
    ...ids.passengerIds,
    ...allTripIds,
    ...allReservationIds,
    ...ids.paymentIds,
  ];
  const actorIds = [...ids.driverIds, ...ids.passengerIds, ...ids.operatorIds];

  if (auditEntities.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.entityId.in(auditEntities)).deleteAll();
  }
  if (actorIds.length > 0) {
    await db.orm.public.AuditLog.where((a) => a.actorId.in(actorIds)).deleteAll();
  }
  if (allReservationIds.length > 0) {
    await db.orm.public.Payment.where((p) => p.reservationId.in(allReservationIds)).deleteAll();
    await db.orm.public.Reservation.where((r) => r.id.in(allReservationIds)).deleteAll();
  }
  if (ids.operatorIds.length > 0) {
    await db.orm.public.Payment.where((p) =>
      p.collectedByOperatorId.in(ids.operatorIds),
    ).deleteAll();
  }
  if (allTripIds.length > 0) {
    await db.orm.public.Approval.where((a) => a.tripId.in(allTripIds)).deleteAll();
    await db.orm.public.DriverSettlement.where((s) => s.tripId.in(allTripIds)).deleteAll();
    await db.orm.public.Trip.where((t) => t.id.in(allTripIds)).deleteAll();
  }
  if (ids.routeIds.length > 0) {
    await db.orm.public.TripRequest.where((r) => r.routeId.in(ids.routeIds)).deleteAll();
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

async function createBaseHierarchy(ids: TestFixtureIds) {
  const tag = uid();
  const now = new Date();
  const pinHash = await bcrypt.hash('123456', 10);

  const region = await db.orm.public.Region.create({
    name: `TestRegion-${tag}`,
    code: `TR-${tag}`,
    updatedAt: now,
  });
  ids.regionIds.push(region.id);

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

  const primaryStation = await db.orm.public.Station.create({
    name: `Primary-${tag}`,
    city: `AA-Primary-${tag}`,
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  ids.stationIds.push(primaryStation.id);

  const stnMgr = await db.orm.public.StationManager.create({
    name: `StnMgr ${tag}`,
    phone: nextPhone(),
    email: `stnmgr-${tag}@safar.test`,
    passwordHash: pinHash,
    stationId: primaryStation.id,
    registeredByRegionalId: reg.id,
    updatedAt: now,
  });
  ids.stationManagerIds.push(stnMgr.id);

  const operator = await db.orm.public.StationOperator.create({
    name: `Op ${tag}`,
    phone: nextPhone(),
    email: `op-${tag}@safar.test`,
    passwordHash: pinHash,
    assignedStationId: primaryStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });
  ids.operatorIds.push(operator.id);

  return { tag, region, operator, pinHash, primaryStation };
}

async function createStation(
  ids: TestFixtureIds,
  regionId: string,
  city: string,
  suffix: string,
) {
  const station = await db.orm.public.Station.create({
    name: `Stn-${city}-${suffix}`,
    city,
    regionId,
    isActive: true,
    updatedAt: new Date(),
  });
  ids.stationIds.push(station.id);
  return station;
}

async function createRoute(
  ids: TestFixtureIds,
  originStationId: string,
  destinationStationId: string,
  fare = '250.00',
  distanceKm: number | null = 100,
) {
  const route = await db.orm.public.Route.create({
    originStationId,
    destinationStationId,
    officialFare: fare,
    distanceKm,
    isActive: true,
    updatedAt: new Date(),
  });
  ids.routeIds.push(route.id);
  // Drivers made before the first route are registered on it.
  if (ids.driverIds.length > 0) {
    await db.orm.public.Driver.where((d) => d.id.in(ids.driverIds))
      .where((d) => d.assignedRouteId.isNull())
      .updateAll({ assignedRouteId: route.id });
  }
  return route;
}

async function createDriverAndVehicle(
  ids: TestFixtureIds,
  operatorId: string,
  pinHash: string,
  opts?: {
    preferredLang?: 'EN' | 'AM' | 'AO';
    licenseExpiry?: Date;
    permitExpiry?: Date;
    isActive?: boolean;
  },
) {
  const tag = uid();
  const now = new Date();
  const defaultFuture = new Date(now.getTime() + 30 * 24 * 60 * 60_000);

  const driver = await db.orm.public.Driver.create({
    name: `Driver ${tag}`,
    phone: nextPhone(),
    passwordHash: pinHash,
    preferredLang: opts?.preferredLang ?? 'EN',
    isActive: opts?.isActive ?? true,
    nationalId: `NID-${tag}`,
    licenseNo: `LIC-${tag}`,
    licenseExpiry: opts?.licenseExpiry ?? defaultFuture,
    registeredByOperatorId: operatorId,
    assignedRouteId: ids.routeIds[0] ?? null,
    updatedAt: now,
  });
  ids.driverIds.push(driver.id);

  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: `ET-${tag}`,
    seatCapacity: 44,
    permitExpiry: opts?.permitExpiry ?? defaultFuture,
    driverId: driver.id,
    updatedAt: now,
  });
  ids.vehicleIds.push(vehicle.id);

  return { driver, vehicle };
}

async function createPassenger(
  ids: TestFixtureIds,
  lang: 'EN' | 'AM' | 'AO',
  name: string,
) {
  const hash = await bcrypt.hash('pass123', 10);
  const passenger = await db.orm.public.Passenger.create({
    name,
    phone: nextPhone(),
    passwordHash: hash,
    preferredLang: lang,
    isActive: true,
    updatedAt: new Date(),
  });
  ids.passengerIds.push(passenger.id);
  return passenger;
}

interface UssdApiResponse {
  status: number;
  body: {
    success: boolean;
    data: {
      sessionId: string;
      type: 'CON' | 'END';
      lang: 'EN' | 'AM' | 'AO';
      response: string;
    };
  };
}

async function postUssd(
  baseUrl: string,
  ussdHeaders: Record<string, string>,
  payload: {
    sessionId: string;
    phoneNumber: string;
    text: string;
    serviceCode?: string;
  },
): Promise<UssdApiResponse> {
  const res = await fetch(`${baseUrl}/api/ussd/session`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...ussdHeaders,
    },
    body: JSON.stringify({
      sessionId: payload.sessionId,
      phoneNumber: payload.phoneNumber,
      text: payload.text,
      serviceCode: payload.serviceCode ?? '*842*4#',
    }),
  });
  const body = (await res.json()) as UssdApiResponse['body'];
  return { status: res.status, body };
}

describe('Driver USSD interactive menu integration', () => {
  let baseUrl = '';
  let server: ReturnType<typeof app.listen>;
  let ids: TestFixtureIds = makeEmptyIds();
  let ussdHeaders: Record<string, string> = {};

  before(async () => {
    assert.ok(env.USSD_GATEWAY_SECRET, 'USSD_GATEWAY_SECRET must be set for tests');
    ussdHeaders = { 'X-USSD-Gateway-Secret': env.USSD_GATEWAY_SECRET };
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
    resetUssdIdempotencyStore();
    resetLoginRateLimit();
    clearRecentSimulatedSms();
    setSmsSenderOverride(null);
  });

  afterEach(async () => {
    setSmsSenderOverride(null);
    mock.restoreAll();
    clearRecentSimulatedSms();
    resetLoginRateLimit();
    resetUssdIdempotencyStore();
    await cleanupFixtures(ids);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  it('says a licence or permit has expired before asking for a route, in EN, AM and AO', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Adama-${envCtx.tag}`, '2');
    await createRoute(ids, origin.id, dest.id, '250.00', 100);
    const past = new Date(Date.now() - 60_000);
    const byLicence = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash, {
      licenseExpiry: past,
    });
    const byPermit = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash, {
      permitExpiry: past,
    });
    const announce = async (phoneNumber: string, language: string) =>
      (
        await postUssd(baseUrl, ussdHeaders, {
          sessionId: `exp-${uid()}`,
          phoneNumber,
          text: `${language}*4*2`,
          serviceCode: '*842#',
        })
      ).body.data;

    for (const [key, lang] of [['1', 'EN'], ['2', 'AM'], ['3', 'AO']] as const) {
      const licence = await announce(byLicence.driver.phone, key);
      assert.equal(licence.type, 'END');
      assert.equal(licence.response, USSD_STRINGS[lang].errors.LICENSE_EXPIRED);
      const permit = await announce(byPermit.driver.phone, key);
      assert.equal(permit.type, 'END');
      assert.equal(permit.response, USSD_STRINGS[lang].errors.PERMIT_EXPIRED);
    }

    // One valid vehicle is enough to go on.
    const now = new Date();
    const valid = await db.orm.public.Vehicle.create({
      plateNo: `ET-${uid()}`,
      seatCapacity: 15,
      permitExpiry: new Date(now.getTime() + 30 * 24 * 60 * 60_000),
      driverId: byPermit.driver.id,
      updatedAt: now,
    });
    ids.vehicleIds.push(valid.id);
    assert.equal((await announce(byPermit.driver.phone, '1')).type, 'CON');
  });

  it('repeats a question on a wrong key and lets the session finish, while three wrong keys end it', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Adama-${envCtx.tag}`, '2');
    await createRoute(ids, origin.id, dest.id, '250.00', 100);

    // Wrong key at language screen repeats in English
    const badLang = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `wk-lang-${uid()}`,
      phoneNumber: driver.phone,
      text: '9',
      serviceCode: '*842#',
    });
    assert.equal(badLang.body.data.type, 'CON');
    assert.equal(badLang.body.data.lang, 'EN');
    assert.ok(badLang.body.data.response.startsWith('Wrong choice. Try again.\n'));
    assert.ok(badLang.body.data.response.includes('1. English'));

    // Recover through wrong keys at language (9->1), main menu (8->4), driver menu (7->2), and time (abc->0800)
    const recovered = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `wk-rec-${uid()}`,
      phoneNumber: driver.phone,
      text: '9*1*8*4*7*2*1*2*abc*0800*1',
      serviceCode: '*842#',
    });
    assert.equal(recovered.body.data.type, 'END');
    assert.ok(recovered.body.data.response.includes('Trip announced'));
    assert.equal((await db.orm.public.Trip.where({ driverId: driver.id }).all()).length, 1);

    // Three wrong keys at language screen end the session
    const threeLang = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `3wk-lang-${uid()}`,
      phoneNumber: driver.phone,
      text: '9*8*7',
      serviceCode: '*842#',
    });
    assert.equal(threeLang.body.data.type, 'END');
    assert.equal(threeLang.body.data.lang, 'EN');
    assert.ok(threeLang.body.data.response.includes('Invalid menu selection'));

    // Three wrong keys at main menu end the session in the chosen language (AM)
    const threeMain = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `3wk-main-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*9*8*7',
      serviceCode: '*842#',
    });
    assert.equal(threeMain.body.data.type, 'END');
    assert.equal(threeMain.body.data.lang, 'AM');
    assert.match(threeMain.body.data.response, /[\u1200-\u137F]/);

    // Three wrong keys inside driver menu end the session without creating a trip
    const threeTime = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `3wk-time-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*abc*2460*9',
      serviceCode: '*842*4#',
    });
    assert.equal(threeTime.body.data.type, 'END');
    assert.ok(threeTime.body.data.response.includes('Invalid menu selection'));
    assert.equal((await db.orm.public.Trip.where({ driverId: driver.id }).all()).length, 1);
  });

  it('shows demand for another typed date and appends noDemand when every number is 0', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const pax = await createPassenger(ids, 'EN', 'Demand Pax');
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Hawassa-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id, '650.00', 275);

    const todayEat = getEthiopianDate(new Date());
    const targetDate = addDaysToEthiopianDate(todayEat, 5);
    const emptyDate = addDaysToEthiopianDate(todayEat, 6);

    await db.orm.public.TripRequest.create({
      passengerId: pax.id,
      routeId: route.id,
      requestedDate: ethiopianDateHourToInstant(targetDate, 9, 0),
      seatsRequested: 7,
      channel: 'USSD',
    });

    const askDatePrompt = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `dem-ask-${uid()}`,
      phoneNumber: driver.phone,
      text: '1*3',
    });
    assert.equal(askDatePrompt.body.data.type, 'CON');
    assert.ok(askDatePrompt.body.data.response.includes('Type day and month'));

    const wrongDatePrompt = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `dem-bad-${uid()}`,
      phoneNumber: driver.phone,
      text: '1*3*3002',
    });
    assert.equal(wrongDatePrompt.body.data.type, 'CON');
    assert.ok(wrongDatePrompt.body.data.response.startsWith('Wrong date. It must be within 60 days.\n'));

    const demandRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `dem-ok-${uid()}`,
      phoneNumber: driver.phone,
      text: `1*3*${toDdMm(targetDate)}`,
    });
    assert.equal(demandRes.body.data.type, 'CON');
    assert.ok(demandRes.body.data.response.endsWith('\n0. Back  00. Menu'));
    assert.ok(demandRes.body.data.response.includes(`Demand (${targetDate}):`));
    assert.ok(demandRes.body.data.response.includes('Out 7 | Ret 0'));
    assert.equal(
      demandRes.body.data.response.includes('No recorded demand for this period.'),
      false,
    );

    const emptyDemandRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `dem-empty-${uid()}`,
      phoneNumber: driver.phone,
      text: `1*3*${toDdMm(emptyDate)}`,
    });
    assert.equal(emptyDemandRes.body.data.type, 'CON');
    assert.ok(emptyDemandRes.body.data.response.includes(`Demand (${emptyDate}):`));
    assert.ok(emptyDemandRes.body.data.response.includes('No recorded demand for this period.'));
  });

  it('announces tomorrow at a typed time, repeats passed time, supports vehicle selection, and Stop saves nothing', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle: vehicle1 } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const vehicle2 = await db.orm.public.Vehicle.create({
      plateNo: `ET-V2-${uid()}`,
      seatCapacity: 28,
      permitExpiry: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      driverId: driver.id,
      updatedAt: new Date(),
    });
    ids.vehicleIds.push(vehicle2.id);

    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Jimma-${envCtx.tag}`, '2');
    await createRoute(ids, origin.id, dest.id, '420.00', 350);

    // 00:00 today EAT is always <= now, so it repeats typeTime with timePassed
    const passedTimeRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ann-past-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*1*0000',
    });
    assert.equal(passedTimeRes.body.data.type, 'CON');
    assert.ok(passedTimeRes.body.data.response.startsWith('This time has passed.\n'));
    assert.ok(passedTimeRes.body.data.response.includes('Type the time'));

    // Tomorrow 14:30 asks chooseVehicle when driver has 2 valid vehicles
    const chooseVehRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ann-veh-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*1430',
    });
    assert.equal(chooseVehRes.body.data.type, 'CON');
    assert.ok(chooseVehRes.body.data.response.includes('Which vehicle?'));
    assert.ok(chooseVehRes.body.data.response.includes(vehicle1.plateNo));
    assert.ok(chooseVehRes.body.data.response.includes(vehicle2.plateNo));
    assert.ok(chooseVehRes.body.data.response.includes('28'));

    // Choosing Stop (2) on confirmAnnounce saves nothing
    const stopRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ann-stop-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*1430*2*2',
    });
    assert.equal(stopRes.body.data.type, 'END');
    assert.equal(stopRes.body.data.response, 'Nothing was changed.');
    assert.equal((await db.orm.public.Trip.where({ driverId: driver.id }).all()).length, 0);
    assert.equal(getRecentSimulatedSms().length, 0);

    // Confirming with vehicle 2 announces tomorrow 14:30 EAT
    const tomorrowEat = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
    const expectedDep = ethiopianDateHourToInstant(tomorrowEat, 14, 30);
    const shortWhen = formatShortEat(expectedDep);

    const confirmRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ann-ok-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*1430*2*1',
    });
    assert.equal(confirmRes.body.data.type, 'END');
    assert.ok(confirmRes.body.data.response.includes('Trip announced'));
    assert.ok(confirmRes.body.data.response.includes(`Vehicle: ${vehicle2.plateNo}`));
    assert.ok(confirmRes.body.data.response.includes(shortWhen));

    const dbTrips = await db.orm.public.Trip.where({ driverId: driver.id }).all();
    assert.equal(dbTrips.length, 1);
    assert.equal(dbTrips[0]?.vehicleId, vehicle2.id);
    assert.equal(dbTrips[0]?.plannedDeparture.getTime(), expectedDep.getTime());
    assert.equal(getRecentSimulatedSms().length, 1);
  });

  it('saves nothing when midnight passes between the summary and Confirm', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Jimma-${envCtx.tag}`, '2');
    await createRoute(ids, origin.id, dest.id, '420.00', 350);

    const nextDay = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
    const midnight = ethiopianDateHourToInstant(nextDay, 0).getTime();
    const sessionId = `midnight-${uid()}`;
    const step = (tokens: string[], at: number) =>
      runDriverMenu({ driver, tokens, lang: 'EN', sessionId, now: new Date(at) });

    const shown = await step(['2', '1', '2', '0800'], midnight - 60_000);
    assert.equal(shown.type, 'CON');
    assert.ok(shown.response.includes('Announce?'));

    const confirmed = await step(['2', '1', '2', '0800', '1'], midnight + 60_000);
    assert.equal(confirmed.response, 'Nothing was changed.');
    assert.equal((await db.orm.public.Trip.where({ driverId: driver.id }).all()).length, 0);
  });

  it('goes back one question or to the menu, and never repeats a finished action', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Jimma-${envCtx.tag}`, '2');
    await createRoute(ids, origin.id, dest.id, '420.00', 350);
    const sessionId = `back-${uid()}`;
    const send = async (text: string, serviceCode = '*842*4#') => {
      const res = await postUssd(baseUrl, ussdHeaders, {
        sessionId,
        phoneNumber: driver.phone,
        text,
        serviceCode,
      });
      return res.body.data;
    };
    const trips = () => db.orm.public.Trip.where({ driverId: driver.id }).all();

    // The first screen has nothing before it.
    const menu = await send('');
    assert.equal(menu.response.includes('0. Back'), false);
    assert.equal((await send('0')).response, `Wrong choice. Try again.\n${menu.response}`);

    // Every question shows the way back, and Back drops exactly one answer.
    const route = await send('2');
    assert.ok(route.response.endsWith('\n0. Back  00. Menu'));
    const day = await send('2*1');
    const time = await send('2*1*2');
    assert.equal((await send('2*1*2*0')).response, day.response);
    assert.equal((await send('2*1*2*0*0')).response, route.response);
    assert.equal((await send('2*1*2*0*0*0')).response, menu.response);
    assert.equal((await send('2*1*2*00')).response, menu.response);

    // Wrong keys before Back do not count as answers, and midnight is still a time.
    assert.equal((await send('2*1*2*9*0')).response, day.response);
    assert.ok((await send('2*1*2*0000')).response.includes('00:00'));

    // Back from a result page works too.
    const demandDay = await send('1');
    assert.equal((await send('1*1*0')).response, demandDay.response);
    assert.equal((await send('1*1*00*2*1*2')).response, time.response);

    // Language and main menu are part of the same way back.
    const main = await send('1', '*842#');
    assert.ok(main.response.endsWith('\n0. Back'));
    assert.equal((await send('1*4*0', '*842#')).response, main.response);
    assert.equal((await send('1*0', '*842#')).response, (await send('', '*842#')).response);

    // The driver changes the time after reading the summary: only the new time is saved.
    assert.ok((await send('2*1*2*0800')).response.includes('08:00'));
    const changed = await send('2*1*2*0800*0*0930');
    assert.ok(changed.response.includes('09:30'));
    assert.equal(changed.response.includes('08:00'), false);
    assert.equal((await trips()).length, 0);
    const done = await send('2*1*2*0800*0*0930*1');
    assert.equal(done.type, 'END');
    assert.ok(done.response.includes('Trip announced'));

    // After the call ended, Back and Menu can neither undo nor repeat it.
    for (const extra of ['0', '0*1', '00', '00*2*1*2*1500*1']) {
      assert.equal((await send(`2*1*2*0800*0*0930*1*${extra}`)).type, 'END');
    }
    const saved = await trips();
    for (const trip of saved) ids.tripIds.push(trip.id);
    assert.equal(saved.length, 1);
    const nextDay = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
    assert.equal(
      new Date(saved[0]?.plannedDeparture ?? 0).getTime(),
      ethiopianDateHourToInstant(nextDay, 9, 30).getTime(),
    );
  });

  it('changes nothing when extra keys follow the last answer', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Jimma-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id, '420.00', 350);
    const send = (text: string) =>
      postUssd(baseUrl, ussdHeaders, {
        sessionId: `extra-${uid()}`,
        phoneNumber: driver.phone,
        text,
      });

    assert.equal((await send('2*1*2*0800*1*1')).body.data.type, 'END');
    assert.equal((await db.orm.public.Trip.where({ driverId: driver.id }).all()).length, 0);

    const trip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(Date.now() + 4 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(trip.id);
    assert.equal((await send('4*1*1*3*2*1')).body.data.type, 'END');
    assert.equal((await send('4*1*2*3*1*1')).body.data.type, 'END');
    const after = await db.orm.public.Trip.where({ id: trip.id }).first();
    assert.equal(after?.status, 'Announced');
    assert.equal(after?.delayOrCancelNote ?? null, null);
  });

  it('announces a round trip and repeats the return day question when return is too early', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Adama-${envCtx.tag}`, '2');
    // 100 km -> 2h duration at 50 km/h
    const outRoute = await createRoute(ids, origin.id, dest.id, '220.00', 100);
    await createRoute(ids, dest.id, origin.id, '220.00', 100);

    const tomorrowEat = addDaysToEthiopianDate(getEthiopianDate(new Date()), 1);
    const goingDep = ethiopianDateHourToInstant(tomorrowEat, 8, 0);
    const durationMs = calculateTripDurationMs(
      outRoute.distanceKm,
      env.TRIP_AVERAGE_SPEED_KMH,
      env.TRIP_DEFAULT_DURATION_MINUTES,
    );
    const expectedArrival = new Date(goingDep.getTime() + durationMs);
    const expectedArrivalShort = formatShortEat(expectedArrival);

    // Route 1 is Adama->Addis Ababa, reverse is Addis Ababa->Adama.
    // Going tomorrow 08:00, return same day 09:00 is before ~10:00 arrival -> repeats return day question
    const tooEarlyRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `rt-early-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*0800*2*1*0900',
    });
    assert.equal(tooEarlyRes.body.data.type, 'CON');
    assert.ok(
      tooEarlyRes.body.data.response.startsWith(
        `Return must be after arrival, about ${expectedArrivalShort}.\n`,
      ),
    );
    assert.ok(tooEarlyRes.body.data.response.includes('Return day?'));

    // Recover by picking same day (1) and 12:00 (1200), then confirm (1)
    const confirmPreview = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `rt-prev-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*0800*2*1*0900*1*1200',
    });
    assert.equal(confirmPreview.body.data.type, 'CON');
    assert.ok(confirmPreview.body.data.response.includes(formatShortEat(goingDep)));
    assert.ok(
      confirmPreview.body.data.response.includes(
        formatShortEat(ethiopianDateHourToInstant(tomorrowEat, 12, 0)),
      ),
    );

    const roundTripRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `rt-ok-${uid()}`,
      phoneNumber: driver.phone,
      text: '2*1*2*0800*2*1*0900*1*1200*1',
    });
    assert.equal(roundTripRes.body.data.type, 'END');
    assert.ok(roundTripRes.body.data.response.includes('Trip announced'));
    assert.ok(roundTripRes.body.data.response.includes(`Adama-${envCtx.tag} -> Addis-${envCtx.tag}`));
    assert.ok(roundTripRes.body.data.response.includes(`Addis-${envCtx.tag} -> Adama-${envCtx.tag}`));
    assert.ok(roundTripRes.body.data.response.includes(formatShortEat(goingDep)));
    assert.ok(
      roundTripRes.body.data.response.includes(
        formatShortEat(ethiopianDateHourToInstant(tomorrowEat, 12, 0)),
      ),
    );

    const dbTrips = await db.orm.public.Trip.where({ driverId: driver.id }).all();
    assert.equal(dbTrips.length, 2);
    assert.equal(getRecentSimulatedSms().length, 2);
  });

  it('sends Mechanical Check delay of 60 minutes in AM passenger SMS', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Hawassa-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const trip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(Date.now() + 4 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(trip.id);

    const paxAm = await createPassenger(ids, 'AM', 'Amharic Pax');
    const res = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: paxAm.id,
      seatNo: 1,
      bookingCode: `BK-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: new Date(),
    });
    ids.reservationIds.push(res.id);

    const delayRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `del60-${uid()}`,
      phoneNumber: driver.phone,
      text: '4*1*1*3*2',
    });
    assert.equal(delayRes.body.data.type, 'END');
    assert.ok(delayRes.body.data.response.includes('+60m total'));

    const dbTrip = await db.orm.public.Trip.where({ id: trip.id }).first();
    assert.equal(dbTrip?.status, 'Delayed');
    assert.ok(dbTrip?.delayOrCancelNote?.includes('Mechanical Check'));

    const smsList = getRecentSimulatedSms();
    assert.equal(smsList.length, 1);
    assert.equal(smsList[0]?.lang, 'AM');
    assert.ok(smsList[0]?.message.includes('60'));
    assert.ok(smsList[0]?.message.includes('የሜካኒክ ምርመራ'));
  });

  it('requires confirmation to cancel, changes nothing on No, and deduplicates repeated cancel text', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Adama-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const plannedDep = new Date(Date.now() + 4 * 60 * 60_000);
    const trip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: plannedDep,
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(trip.id);

    const pax = await createPassenger(ids, 'AO', 'Oromo Pax');
    const reservation = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: pax.id,
      seatNo: 1,
      bookingCode: `BK-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: new Date(),
    });
    ids.reservationIds.push(reservation.id);

    // Selecting reason shows confirmation prompt without cancelling yet
    const confirmPrompt = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `can-prev-${uid()}`,
      phoneNumber: driver.phone,
      text: '4*1*2*3',
    });
    assert.equal(confirmPrompt.body.data.type, 'CON');
    assert.ok(confirmPrompt.body.data.response.includes('1 booked.'));
    assert.ok(confirmPrompt.body.data.response.includes('1. Yes, cancel'));
    assert.equal((await db.orm.public.Trip.where({ id: trip.id }).first())?.status, 'Announced');

    // Choosing 2 (No) ends with nothingChanged and leaves trip/reservation/SMS untouched
    const cancelNo = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `can-no-${uid()}`,
      phoneNumber: driver.phone,
      text: '4*1*2*3*2',
    });
    assert.equal(cancelNo.body.data.type, 'END');
    assert.equal(cancelNo.body.data.response, 'Nothing was changed.');
    assert.equal((await db.orm.public.Trip.where({ id: trip.id }).first())?.status, 'Announced');
    assert.equal(
      (await db.orm.public.Reservation.where({ id: reservation.id }).first())?.status,
      'Confirmed',
    );
    assert.equal(getRecentSimulatedSms().length, 0);

    // Repeating the full cancel text acts once (even with local 07... phone format)
    const cancelSessionId = `can-yes-${uid()}`;
    const cancel1 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: cancelSessionId,
      phoneNumber: driver.phone,
      text: '4*1*2*3*1',
    });
    assert.equal(cancel1.body.data.type, 'END');
    assert.ok(cancel1.body.data.response.includes('Cancelled'));

    const localPhone = `0${driver.phone.slice(4)}`;
    const cancel2 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: cancelSessionId,
      phoneNumber: localPhone,
      text: '4*1*2*3*1',
    });
    assert.equal(cancel2.body.data.type, 'END');
    assert.equal(cancel2.body.data.response, cancel1.body.data.response);

    const smsList = getRecentSimulatedSms();
    assert.equal(smsList.length, 1);
    assert.equal(smsList[0]?.lang, 'AO');
    assert.ok(smsList[0]?.message.includes('Konkolaachisaan argamuu hin dandeenye'));
    assert.equal(
      (
        await db.orm.public.AuditLog.where({
          entityId: trip.id,
          action: 'TRIP_CANCELLED',
        }).all()
      ).length,
      1,
    );
  });

  it('keeps the originally chosen trip index during a session even if another trip leaves the list', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Adama-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const now = Date.now();
    const trip1 = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(now + 2 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    const trip2 = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(now + 6 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(trip1.id, trip2.id);

    // Session A opens action 4 and sees [1: trip1, 2: trip2]
    const sessionA = `snap-ok-${uid()}`;
    const listA = await postUssd(baseUrl, ussdHeaders, {
      sessionId: sessionA,
      phoneNumber: driver.phone,
      text: '4',
    });
    assert.equal(listA.body.data.type, 'CON');

    // Session B opens action 4 and also snapshots [1: trip1, 2: trip2]
    const sessionB = `snap-gone-${uid()}`;
    const listB = await postUssd(baseUrl, ussdHeaders, {
      sessionId: sessionB,
      phoneNumber: driver.phone,
      text: '4',
    });
    assert.equal(listB.body.data.type, 'CON');

    // External update removes trip1 from active list
    await db.orm.public.Trip.where({ id: trip1.id }).update({
      status: 'Departed',
      updatedAt: new Date(),
    });

    // In session B, choosing #1 still resolves to trip1 and returns INVALID_TRIP_STATE instead of cancelling trip2
    const cancelStale1 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: sessionB,
      phoneNumber: driver.phone,
      text: '4*1*2*3*1',
    });
    assert.equal(cancelStale1.body.data.type, 'END');
    assert.ok(cancelStale1.body.data.response.includes('cannot be updated'));
    assert.equal((await db.orm.public.Trip.where({ id: trip2.id }).first())?.status, 'Announced');

    // In session A, choosing #2 still resolves to trip2 and cancels it
    const cancelOriginal2 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: sessionA,
      phoneNumber: driver.phone,
      text: '4*2*2*3*1',
    });
    assert.equal(cancelOriginal2.body.data.type, 'END');
    assert.ok(cancelOriginal2.body.data.response.includes('Cancelled'));
    assert.equal((await db.orm.public.Trip.where({ id: trip2.id }).first())?.status, 'Cancelled');
  });

  it('hides cancelled and old trips in My trips and formats active entries 4 per page', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Hawassa-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const now = Date.now();
    const depApproved = new Date(now + 2 * 60 * 60_000);
    const approvedTrip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: depApproved,
      status: 'Approved',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(approvedTrip.id);

    await db.orm.public.Approval.create({
      tripId: approvedTrip.id,
      operatorId: envCtx.operator.id,
      approvalCode: 'APR-1904',
      capabilityPassed: true,
      decision: 'Approved',
      decidedAt: new Date(),
    });

    const pax = await createPassenger(ids, 'EN', 'Booked Pax');
    const reservation = await db.orm.public.Reservation.create({
      tripId: approvedTrip.id,
      passengerId: pax.id,
      seatNo: 1,
      bookingCode: `BK-${uid()}`,
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: new Date(),
    });
    ids.reservationIds.push(reservation.id);

    const extraTripDefs = [
      { offsetH: 4, status: 'Announced' as const },
      { offsetH: 6, status: 'Delayed' as const },
      { offsetH: 8, status: 'Rejected' as const },
      { offsetH: 10, status: 'Boarding' as const },
      { offsetH: 3, status: 'Cancelled' as const },
      { offsetH: 5, status: 'Departed' as const },
      { offsetH: -14, status: 'Announced' as const },
    ];
    for (const def of extraTripDefs) {
      const t = await db.orm.public.Trip.create({
        routeId: route.id,
        stationId: origin.id,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(now + def.offsetH * 60 * 60_000),
        status: def.status,
        isFlagged: def.status === 'Rejected',
        updatedAt: new Date(),
      });
      ids.tripIds.push(t.id);
    }

    // 5 visible trips -> page 1 has 4 entries + 99. More
    const p1 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `my-p1-${uid()}`,
      phoneNumber: driver.phone,
      text: '3',
    });
    assert.equal(p1.body.data.type, 'CON');
    assert.ok(
      p1.body.data.response.includes(
        `1. Addis-${envCtx.tag}->Hawassa-${envCtx.tag} ${formatShortEat(depApproved)} | Approved [APR-1904] (1/44)`,
      ),
    );
    assert.ok(p1.body.data.response.includes('\n99. More\n0. Back'));
    assert.equal(p1.body.data.response.includes('Cancelled'), false);
    assert.equal(p1.body.data.response.includes('Departed'), false);

    // Page 2 has the 5th visible trip (Boarding); the driver can go back from it
    const p2 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `my-p2-${uid()}`,
      phoneNumber: driver.phone,
      text: '3*99',
    });
    assert.equal(p2.body.data.type, 'CON');
    assert.ok(p2.body.data.response.includes('5. '));
    assert.ok(p2.body.data.response.includes('Boarding'));
    assert.equal(p2.body.data.response.includes('Cancelled'), false);

    // Driver with only a Cancelled trip gets noActiveTrips
    const { driver: cancelledOnlyDriver, vehicle: coVehicle } = await createDriverAndVehicle(
      ids,
      envCtx.operator.id,
      envCtx.pinHash,
    );
    const cancelledOnlyTrip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: cancelledOnlyDriver.id,
      vehicleId: coVehicle.id,
      plannedDeparture: new Date(now + 4 * 60 * 60_000),
      status: 'Cancelled',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(cancelledOnlyTrip.id);

    const noneRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `my-none-${uid()}`,
      phoneNumber: cancelledOnlyDriver.phone,
      text: '3',
    });
    assert.equal(noneRes.body.data.type, 'END');
    assert.equal(noneRes.body.data.response, 'No active trips found for your driver profile.');
  });
});
