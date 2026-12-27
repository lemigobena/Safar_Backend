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
  translateKnownUssdError,
} from '../../src/adapters/ussdSms.adapter.js';
import { app } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { resetLoginRateLimit } from '../../src/middlewares/rateLimit.middleware.js';
import { EAT_OFFSET_MS } from '../../src/utils/ethiopianTime.js';
import { AppError, Errors } from '../../src/utils/response.js';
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

/** `DDMM` five days ahead, so typed departures never meet the test trips planned hours from now. */
function farDayMonth(): string {
  const day = new Date(Date.now() + EAT_OFFSET_MS + 5 * 24 * 60 * 60_000);
  return `${String(day.getUTCDate()).padStart(2, '0')}${String(day.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatShortEat(instant: Date): string {
  const shifted = new Date(instant.getTime() + EAT_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${min}`;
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
    skipVehicle?: boolean;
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
    updatedAt: now,
  });
  ids.driverIds.push(driver.id);

  let vehicle: { id: string; plateNo: string } | null = null;
  if (!opts?.skipVehicle) {
    const created = await db.orm.public.Vehicle.create({
      plateNo: `ET-${tag}`,
      seatCapacity: 44,
      permitExpiry: opts?.permitExpiry ?? defaultFuture,
      driverId: driver.id,
      updatedAt: now,
    });
    ids.vehicleIds.push(created.id);
    vehicle = created;
  }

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

interface MenuEntry {
  number: number;
  label: string;
}

function parseMenuPage(responseText: string): { entries: MenuEntry[]; hasMore: boolean } {
  const lines = responseText.split('\n');
  const entries: MenuEntry[] = [];
  let hasMore = false;

  for (const line of lines) {
    if (/^99\.\s+/.test(line)) {
      hasMore = true;
      continue;
    }
    const match = /^([1-9]\d*)\.\s+(.+)$/.exec(line);
    if (match?.[1] && match[2]) {
      entries.push({ number: Number(match[1]), label: match[2] });
    }
  }

  return { entries, hasMore };
}

async function readAllMenuPages(
  baseUrl: string,
  ussdHeaders: Record<string, string>,
  phoneNumber: string,
  baseText: string,
  serviceCode = '*842*4#',
): Promise<
  Array<{
    pageTokens: string[];
    response: string;
    entries: MenuEntry[];
    hasMore: boolean;
  }>
> {
  const pages: Array<{
    pageTokens: string[];
    response: string;
    entries: MenuEntry[];
    hasMore: boolean;
  }> = [];
  const pageTokens: string[] = [];

  for (let page = 0; page < 50; page += 1) {
    const text = pageTokens.length === 0 ? baseText : `${baseText}*${pageTokens.join('*')}`;
    const res = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `scan-${uid()}-${page}`,
      phoneNumber,
      text,
      serviceCode,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.type, 'CON');
    const parsed = parseMenuPage(res.body.data.response);
    pages.push({
      pageTokens: [...pageTokens],
      response: res.body.data.response,
      entries: parsed.entries,
      hasMore: parsed.hasMore,
    });
    if (!parsed.hasMore) break;
    pageTokens.push('99');
  }

  return pages;
}

async function findMenuEntry(
  baseUrl: string,
  ussdHeaders: Record<string, string>,
  phoneNumber: string,
  baseText: string,
  predicate: (entry: MenuEntry) => boolean,
  serviceCode = '*842*4#',
): Promise<{ pageTokens: string[]; entry: MenuEntry }> {
  const pages = await readAllMenuPages(baseUrl, ussdHeaders, phoneNumber, baseText, serviceCode);
  for (const page of pages) {
    const found = page.entries.find(predicate);
    if (found) {
      return { pageTokens: page.pageTokens, entry: found };
    }
  }
  throw new Error(`Could not find menu entry under ${baseText}`);
}

const FORBIDDEN_ENGLISH_PHRASES = [
  'Safar Driver Menu',
  'Search & Book',
  'View Demand',
  'Announce Intended Trip',
  'Demand (',
  'Out ',
  'Ret ',
  'Trip announced',
  'Coach:',
  'Vehicle:',
  'Fare:',
  'SMS receipt',
  'SMS confirmation',
  'Trip updated',
  'New departure:',
  'Booked passengers',
  'No vehicle with a valid',
  'No active trips',
  'No active routes',
  'Invalid menu',
  'Wrong choice',
  'Which day?',
  'Type day and month',
  'Wrong date',
  'Type the time',
  'Wrong time',
  'This time has passed',
  'Which vehicle?',
  'Add a return trip?',
  'Return day?',
  'Return must be after',
  'Announce?',
  'Nothing was changed',
  'No recorded demand',
  'How long is the delay?',
  'Why?',
  'Why cancel?',
  'booked.',
  'Select route',
  'Select departure',
  'Select trip',
  'Update trip',
  'Report Delay',
  'Report delay',
  'Cancel Trip',
  'Cancel trip',
  'Phone not registered',
  'Passenger booking',
  'Driving license',
  'Vehicle operating permit',
  'Trip overlaps',
  'cannot be updated',
  'Selected route',
  'Driver account is inactive',
  'could not be completed',
  '99. More',
  'Back',
  '. Menu',
  'Announced',
  'Boarding',
  'Approved',
  'Departed',
  'Arrived',
  'Delayed',
  'Rejected',
  'Cancelled',
];

function assertNoFixedEnglishSentence(response: string, lang: 'AM' | 'AO'): void {
  for (const phrase of FORBIDDEN_ENGLISH_PHRASES) {
    assert.equal(
      response.includes(phrase),
      false,
      `Expected no fixed English phrase "${phrase}" in ${lang} response:\n${response}`,
    );
  }
  if (lang === 'AM') {
    assert.match(response, /[\u1200-\u137F]/, `Expected Amharic script in AM response:\n${response}`);
  }
}

describe('Dependable USSD menu integration', () => {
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

  it('orders option 2 routes identically regardless of creation order (origin, destination, id)', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const tag = envCtx.tag;

    const cityA = await createStation(ids, envCtx.region.id, `Alpha-${tag}`, '1');
    const cityB = await createStation(ids, envCtx.region.id, `Beta-${tag}`, '2');
    const cityM = await createStation(ids, envCtx.region.id, `Mid-${tag}`, '3');
    // A second station in the same city gives two routes with equal names.
    const cityM2 = await createStation(ids, envCtx.region.id, `Mid-${tag}`, '5');
    const cityZ = await createStation(ids, envCtx.region.id, `Zeta-${tag}`, '4');

    // Create in scrambled / reverse order, including two routes sharing origin & destination city
    const rZB = await createRoute(ids, cityZ.id, cityB.id, '400.00');
    const rAZ = await createRoute(ids, cityA.id, cityZ.id, '350.00');
    const rAM1 = await createRoute(ids, cityA.id, cityM.id, '210.00');
    const rAM2 = await createRoute(ids, cityA.id, cityM2.id, '220.00');

    const [firstAm, secondAm] = [rAM1, rAM2].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    assert.ok(firstAm && secondAm);

    const pages1 = await readAllMenuPages(baseUrl, ussdHeaders, driver.phone, '2');
    const labels1 = pages1.flatMap((p) => p.entries).map((e) => e.label);

    const idxAM1 = labels1.findIndex(
      (l) => l.includes(`Alpha-${tag} -> Mid-${tag}`) && l.includes(`${Number(firstAm.officialFare)} ETB`),
    );
    const idxAM2 = labels1.findIndex(
      (l) => l.includes(`Alpha-${tag} -> Mid-${tag}`) && l.includes(`${Number(secondAm.officialFare)} ETB`),
    );
    const idxAZ = labels1.findIndex((l) => l.includes(`Alpha-${tag} -> Zeta-${tag}`));
    const idxZB = labels1.findIndex((l) => l.includes(`Zeta-${tag} -> Beta-${tag}`));

    assert.ok(idxAM1 !== -1 && idxAM2 !== -1 && idxAZ !== -1 && idxZB !== -1);
    assert.ok(idxAM1 < idxAM2, 'Same origin & dest routes must sort by id');
    assert.ok(idxAM2 < idxAZ, 'Same origin routes must sort by destination');
    assert.ok(idxAZ < idxZB, 'Routes must sort by origin first');

    // Recreate routes in forward order and verify the relative order is unchanged
    await db.orm.public.Route.where((r) => r.id.in([rZB.id, rAZ.id, rAM1.id, rAM2.id])).deleteAll();
    ids.routeIds = ids.routeIds.filter((id) => ![rZB.id, rAZ.id, rAM1.id, rAM2.id].includes(id));

    const fAM1 = await createRoute(ids, cityA.id, cityM.id, '210.00');
    const fAM2 = await createRoute(ids, cityA.id, cityM2.id, '220.00');
    const fAZ = await createRoute(ids, cityA.id, cityZ.id, '350.00');
    const fZB = await createRoute(ids, cityZ.id, cityB.id, '400.00');

    const [sortedF1, sortedF2] = [fAM1, fAM2].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    assert.ok(sortedF1 && sortedF2);

    const pages2 = await readAllMenuPages(baseUrl, ussdHeaders, driver.phone, '2');
    const labels2 = pages2.flatMap((p) => p.entries).map((e) => e.label);

    const jAM1 = labels2.findIndex(
      (l) => l.includes(`Alpha-${tag} -> Mid-${tag}`) && l.includes(`${Number(sortedF1.officialFare)} ETB`),
    );
    const jAM2 = labels2.findIndex(
      (l) => l.includes(`Alpha-${tag} -> Mid-${tag}`) && l.includes(`${Number(sortedF2.officialFare)} ETB`),
    );
    const jAZ = labels2.findIndex((l) => l.includes(`Alpha-${tag} -> Zeta-${tag}`));
    const jZB = labels2.findIndex((l) => l.includes(`Zeta-${tag} -> Beta-${tag}`));

    assert.ok(jAM1 !== -1 && jAM2 !== -1 && jAZ !== -1 && jZB !== -1);
    assert.ok(jAM1 < jAM2 && jAM2 < jAZ && jAZ < jZB);
    assert.ok(fAZ.id && fZB.id);
  });

  it('pages 12 routes over 3 pages, selects entries 7 and 12, and rejects out-of-page, trailing 0, and malformed choices', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver: d1 } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    const { driver: d2 } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);

    const cities = [
      'Adama',
      'ArbaMinch',
      'Assosa',
      'Axum',
      'BahirDar',
      'Bishoftu',
      'DebreBirhan',
      'Dessie',
      'DireDawa',
      'Gondar',
      'Harar',
      'Hawassa',
      'Jimma',
    ];
    const stations: Array<Awaited<ReturnType<typeof createStation>>> = [];
    for (let i = 0; i < cities.length; i += 1) {
      stations.push(
        await createStation(ids, envCtx.region.id, `${cities[i]}-${envCtx.tag}`, String(i)),
      );
    }

    for (let i = 0; i < 12; i += 1) {
      const origin = stations[i];
      const dest = stations[i + 1];
      assert.ok(origin && dest);
      await createRoute(ids, origin.id, dest.id, `${200 + i * 10}.00`);
    }

    // Page 1 (entries 1..5 + 99. More)
    const p1 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `pg1-${uid()}`,
      phoneNumber: d1.phone,
      text: '2',
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.type, 'CON');
    const parsedP1 = parseMenuPage(p1.body.data.response);
    assert.equal(parsedP1.entries.length, 5);
    assert.deepEqual(
      parsedP1.entries.map((e) => e.number),
      [1, 2, 3, 4, 5],
    );
    assert.equal(parsedP1.hasMore, true);
    assert.ok(p1.body.data.response.includes('\n99. More\n0. Back'));

    // Page 2 (entries 6..10 + 99. More)
    const p2 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `pg2-${uid()}`,
      phoneNumber: d1.phone,
      text: '2*99',
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.body.data.type, 'CON');
    const parsedP2 = parseMenuPage(p2.body.data.response);
    assert.equal(parsedP2.entries.length, 5);
    assert.deepEqual(
      parsedP2.entries.map((e) => e.number),
      [6, 7, 8, 9, 10],
    );
    assert.equal(parsedP2.hasMore, true);

    // Choose entry 7 from page 2 (2*99*7*2*0800*1)
    const entry7 = parsedP2.entries.find((e) => e.number === 7);
    assert.ok(entry7);
    const ann7 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ann7-${uid()}`,
      phoneNumber: d1.phone,
      text: '2*99*7*2*0800*1',
    });
    assert.equal(ann7.status, 200);
    assert.equal(ann7.body.data.type, 'END');
    assert.ok(ann7.body.data.response.includes('Trip announced'));
    const entry7RouteLabel = entry7.label.split(' (')[0] ?? '';
    assert.ok(ann7.body.data.response.includes(entry7RouteLabel));

    // Page 3 (entries 11..12+)
    const p3 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `pg3-${uid()}`,
      phoneNumber: d2.phone,
      text: '2*99*99',
    });
    assert.equal(p3.status, 200);
    assert.equal(p3.body.data.type, 'CON');
    const parsedP3 = parseMenuPage(p3.body.data.response);
    assert.ok(parsedP3.entries.length >= 2);
    const entry12 = parsedP3.entries.find((e) => e.number === 12);
    assert.ok(entry12);

    // Choose entry 12 from page 3 (2*99*99*12*2*0800*1)
    const ann12 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ann12-${uid()}`,
      phoneNumber: d2.phone,
      text: '2*99*99*12*2*0800*1',
    });
    assert.equal(ann12.status, 200);
    assert.equal(ann12.body.data.type, 'END');
    assert.ok(ann12.body.data.response.includes('Trip announced'));
    const entry12RouteLabel = entry12.label.split(' (')[0] ?? '';
    assert.ok(ann12.body.data.response.includes(entry12RouteLabel));

    // Verify 0 on the last page is a wrong choice (repeats once, ends on 3rd)
    const allPages = await readAllMenuPages(baseUrl, ussdHeaders, d2.phone, '2');
    const lastPage = allPages[allPages.length - 1];
    assert.ok(lastPage);
    assert.equal(lastPage.hasMore, false);
    const zeroOnLastRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `last0-${uid()}`,
      phoneNumber: d2.phone,
      text: ['2', ...lastPage.pageTokens, '99'].join('*'),
    });
    assert.equal(zeroOnLastRes.status, 200);
    assert.equal(zeroOnLastRes.body.data.type, 'CON');
    assert.ok(zeroOnLastRes.body.data.response.includes('Wrong choice. Try again.'));

    const zeroOnLast3Res = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `last0x3-${uid()}`,
      phoneNumber: d2.phone,
      text: ['2', ...lastPage.pageTokens, '99', '99', '99'].join('*'),
    });
    assert.equal(zeroOnLast3Res.status, 200);
    assert.equal(zeroOnLast3Res.body.data.type, 'END');
    assert.ok(zeroOnLast3Res.body.data.response.includes('Invalid menu selection'));

    // Entries not on the currently shown page are rejected (retry once, end on 3rd wrong)
    for (const [badOnce, badThree] of [
      ['2*7', '2*7*7*7'],
      ['2*99*2', '2*99*2*2*2'],
      ['2*99*99*7', '2*99*99*7*7*7'],
      ['2*99*99*999', '2*99*99*999*999*999'],
    ] as const) {
      const res1 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `offpage1-${uid()}`,
        phoneNumber: d2.phone,
        text: badOnce,
      });
      assert.equal(res1.status, 200);
      assert.equal(res1.body.data.type, 'CON');
      assert.ok(res1.body.data.response.includes('Wrong choice. Try again.'));

      const res3 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `offpage3-${uid()}`,
        phoneNumber: d2.phone,
        text: badThree,
      });
      assert.equal(res3.status, 200);
      assert.equal(res3.body.data.type, 'END');
      assert.ok(res3.body.data.response.includes('Invalid menu selection'));
    }

    // Odd numbers / malformed inputs are refused (retry once, end on 3rd wrong)
    for (const [oddOnce, oddThree] of [
      ['2*1.5', '2*1.5*1.5*1.5'],
      ['2*1e0', '2*1e0*1e0*1e0'],
      ['2* 1', '2* 1* 1* 1'],
      ['2*', '2***'],
      ['2*99*', '2*99***'],
      ['2*01', '2*01*01*01'],
      ['2*+1', '2*+1*+1*+1'],
      ['2*-1', '2*-1*-1*-1'],
      [' 2', ' 2* 2* 2'],
    ] as const) {
      const res1 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `odd1-${uid()}`,
        phoneNumber: d2.phone,
        text: oddOnce,
      });
      assert.equal(res1.status, 200);
      assert.equal(res1.body.data.type, 'CON');
      assert.ok(
        res1.body.data.response.includes('Wrong choice. Try again.'),
        `Expected retry prompt for "${oddOnce}", got: ${res1.body.data.response}`,
      );

      const res3 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `odd3-${uid()}`,
        phoneNumber: d2.phone,
        text: oddThree,
      });
      assert.equal(res3.status, 200);
      assert.equal(res3.body.data.type, 'END');
      assert.ok(
        res3.body.data.response.includes('Invalid menu selection'),
        `Expected invalid selection for "${oddThree}", got: ${res3.body.data.response}`,
      );
    }

    // Ensure no extra trips were created beyond the 2 valid announcements
    assert.equal((await db.orm.public.Trip.where({ driverId: d1.id }).all()).length, 1);
    assert.equal((await db.orm.public.Trip.where({ driverId: d2.id }).all()).length, 1);
  });

  it('sorts and pages option 4 trips by soonest planned departure then id', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    assert.ok(vehicle);

    const origin = await createStation(ids, envCtx.region.id, `Addis-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Adama-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const now = Date.now();
    // Create 7 trips out of chronological order, including two sharing the same plannedDeparture
    const offsetsHours = [20, 4, 16, 8, 8, 2, 24];
    const createdTrips: Array<{ id: string; plannedDeparture: Date }> = [];
    for (const h of offsetsHours) {
      const t = await db.orm.public.Trip.create({
        routeId: route.id,
        stationId: origin.id,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(now + h * 60 * 60_000),
        status: 'Announced',
        isFlagged: false,
        updatedAt: new Date(),
      });
      ids.tripIds.push(t.id);
      createdTrips.push(t);
    }

    const expectedOrder = [...createdTrips].sort((a, b) => {
      const diff = a.plannedDeparture.getTime() - b.plannedDeparture.getTime();
      if (diff !== 0) return diff;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    // Page 1 shows 5 soonest trips + 99. More
    const p1 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `opt4-p1-${uid()}`,
      phoneNumber: driver.phone,
      text: '4',
    });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.type, 'CON');
    const parsedP1 = parseMenuPage(p1.body.data.response);
    assert.equal(parsedP1.entries.length, 5);
    assert.equal(parsedP1.hasMore, true);
    for (let i = 0; i < 5; i += 1) {
      const expectedTrip = expectedOrder[i];
      const entry = parsedP1.entries[i];
      assert.ok(expectedTrip && entry);
      assert.equal(entry.number, i + 1);
      assert.ok(
        entry.label.includes(formatShortEat(expectedTrip.plannedDeparture)),
      );
    }

    // Page 2 shows entries 6 and 7 without 99. More
    const p2 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `opt4-p2-${uid()}`,
      phoneNumber: driver.phone,
      text: '4*99',
    });
    assert.equal(p2.status, 200);
    assert.equal(p2.body.data.type, 'CON');
    const parsedP2 = parseMenuPage(p2.body.data.response);
    assert.equal(parsedP2.entries.length, 2);
    assert.equal(parsedP2.hasMore, false);
    assert.deepEqual(
      parsedP2.entries.map((e) => e.number),
      [6, 7],
    );

    // 0 on last page & off-page entry & odd numbers are refused (retry once, end on 3rd wrong)
    for (const [badOnce, badThree] of [
      ['4*99*99', '4*99*99*99*99'],
      ['4*99*1', '4*99*1*1*1'],
      ['4*7', '4*7*7*7'],
      ['4*1.5', '4*1.5*1.5*1.5'],
      ['4*1e0', '4*1e0*1e0*1e0'],
      ['4* 1', '4* 1* 1* 1'],
      ['4*', '4***'],
      ['4*1*', '4*1***'],
    ] as const) {
      const res1 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `opt4-bad1-${uid()}`,
        phoneNumber: driver.phone,
        text: badOnce,
      });
      assert.equal(res1.status, 200);
      assert.equal(res1.body.data.type, 'CON');
      assert.ok(res1.body.data.response.includes('Wrong choice. Try again.'));

      const res3 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `opt4-bad3-${uid()}`,
        phoneNumber: driver.phone,
        text: badThree,
      });
      assert.equal(res3.status, 200);
      assert.equal(res3.body.data.type, 'END');
      assert.ok(res3.body.data.response.includes('Invalid menu selection'));
    }

    // Selecting entry 7 on page 2 delays the latest (+24h) trip only
    const delay7 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `opt4-7-${uid()}`,
      phoneNumber: driver.phone,
      text: '4*99*7*1*2*1',
    });
    assert.equal(delay7.status, 200);
    assert.equal(delay7.body.data.type, 'END');
    assert.ok(delay7.body.data.response.includes('+30m total'));

    const latestTrip = expectedOrder[6];
    const earliestTrip = expectedOrder[0];
    assert.ok(latestTrip && earliestTrip);
    const dbLatest = await db.orm.public.Trip.where({ id: latestTrip.id }).first();
    const dbEarliest = await db.orm.public.Trip.where({ id: earliestTrip.id }).first();
    assert.equal(dbLatest?.status, 'Delayed');
    assert.equal(dbEarliest?.status, 'Announced');
  });

  it('deduplicates repeated delays, concurrent delays, and repeated announcements, while a new session applies a new delay', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    assert.ok(vehicle);

    const origin = await createStation(ids, envCtx.region.id, `Bishoftu-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `Modjo-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const trip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(Date.now() + 8 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(trip.id);

    const pax = await createPassenger(ids, 'EN', 'Confirmed Pax');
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

    // 1. Two simultaneous copies of the same delay request count once
    const concSessionId = `ussd-conc-${uid()}`;
    const [conc1, conc2] = await Promise.all([
      postUssd(baseUrl, ussdHeaders, {
        sessionId: concSessionId,
        phoneNumber: driver.phone,
        text: '4*1*1*2*1',
      }),
      postUssd(baseUrl, ussdHeaders, {
        sessionId: concSessionId,
        phoneNumber: driver.phone,
        text: '4*1*1*2*1',
      }),
    ]);
    assert.equal(conc1.status, 200);
    assert.equal(conc2.status, 200);
    assert.equal(conc1.body.data.response, conc2.body.data.response);
    assert.ok(conc1.body.data.response.includes('+30m total'));

    assert.equal(getRecentSimulatedSms().length, 1);
    assert.equal(
      (
        await db.orm.public.AuditLog.where({
          entityId: trip.id,
          action: 'TRIP_DELAY_REPORTED',
        }).all()
      ).length,
      1,
    );

    // 2. Repeated delay within 10m (even with local 07... phone spelling) returns the same answer and changes nothing
    const localPhone = `0${driver.phone.slice(4)}`;
    const repeatDelay = await postUssd(baseUrl, ussdHeaders, {
      sessionId: concSessionId,
      phoneNumber: localPhone,
      text: '4*1*1*2*1',
    });
    assert.equal(repeatDelay.status, 200);
    assert.equal(repeatDelay.body.data.response, conc1.body.data.response);
    assert.equal(getRecentSimulatedSms().length, 1);
    assert.equal(
      (
        await db.orm.public.AuditLog.where({
          entityId: trip.id,
          action: 'TRIP_DELAY_REPORTED',
        }).all()
      ).length,
      1,
    );

    // 3. New session with the same text adds another 30m delay -> +60m total
    const newSessionDelay = await postUssd(baseUrl, ussdHeaders, {
      sessionId: `ussd-new-${uid()}`,
      phoneNumber: driver.phone,
      text: '4*1*1*2*1',
    });
    assert.equal(newSessionDelay.status, 200);
    assert.ok(newSessionDelay.body.data.response.includes('+60m total'));
    assert.equal(getRecentSimulatedSms().length, 2);
    assert.equal(
      (
        await db.orm.public.AuditLog.where({
          entityId: trip.id,
          action: 'TRIP_DELAY_REPORTED',
        }).all()
      ).length,
      2,
    );

    // 4. Repeated announcement returns the same success answer, not an overlap error
    clearRecentSimulatedSms();
    const { pageTokens, entry } = await findMenuEntry(
      baseUrl,
      ussdHeaders,
      driver.phone,
      '2',
      (e) => e.label.includes(`Bishoftu-${envCtx.tag} -> Modjo-${envCtx.tag}`),
    );
    const annText = ['2', ...pageTokens, String(entry.number), '3', farDayMonth(), '0800', '1'].join('*');
    const annSession = `ussd-ann-${uid()}`;

    const ann1 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: annSession,
      phoneNumber: driver.phone,
      text: annText,
    });
    assert.equal(ann1.status, 200);
    assert.equal(ann1.body.data.type, 'END');
    assert.ok(ann1.body.data.response.includes('Trip announced'));

    const ann2 = await postUssd(baseUrl, ussdHeaders, {
      sessionId: annSession,
      phoneNumber: driver.phone,
      text: annText,
    });
    assert.equal(ann2.status, 200);
    assert.equal(ann2.body.data.type, 'END');
    assert.equal(ann2.body.data.response, ann1.body.data.response);
    assert.equal(getRecentSimulatedSms().length, 1);

    const driverTrips = await db.orm.public.Trip.where({ driverId: driver.id }).all();
    assert.equal(driverTrips.length, 2);
  });

  it('forgets an unexpected error so a retry works, logs without phone numbers, and handles failed SMS after announcing', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const { driver, vehicle } = await createDriverAndVehicle(ids, envCtx.operator.id, envCtx.pinHash);
    assert.ok(vehicle);

    const origin = await createStation(ids, envCtx.region.id, `Gondar-${envCtx.tag}`, '1');
    const dest = await createStation(ids, envCtx.region.id, `BahirDar-${envCtx.tag}`, '2');
    const route = await createRoute(ids, origin.id, dest.id);

    const trip = await db.orm.public.Trip.create({
      routeId: route.id,
      stationId: origin.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: new Date(Date.now() + 8 * 60 * 60_000),
      status: 'Announced',
      isFlagged: false,
      updatedAt: new Date(),
    });
    ids.tripIds.push(trip.id);

    const loggedErrors: unknown[][] = [];
    mock.method(console, 'error', (...args: unknown[]) => {
      loggedErrors.push(args);
    });

    const originalTx = db.transaction.bind(db);
    let failOnce = true;
    mock.method(db, 'transaction', async (...args: Parameters<typeof db.transaction>) => {
      if (failOnce) {
        failOnce = false;
        throw new Error(`Unexpected DB glitch for ${driver.phone}`);
      }
      return originalTx(...args);
    });

    const retrySession = `ussd-retry-${uid()}`;
    const failedAttempt = await postUssd(baseUrl, ussdHeaders, {
      sessionId: retrySession,
      phoneNumber: driver.phone,
      text: '4*1*1*2*1',
    });
    assert.equal(failedAttempt.status, 200);
    assert.equal(failedAttempt.body.data.type, 'END');
    assert.ok(failedAttempt.body.data.response.includes('could not be completed'));
    assert.equal(failedAttempt.body.data.response.includes('Unexpected DB glitch'), false);
    assert.equal(failedAttempt.body.data.response.includes(driver.phone), false);

    assert.equal(loggedErrors.length, 1);
    assert.equal(JSON.stringify(loggedErrors).includes(driver.phone), false);

    // Retry with the exact same sessionId and text succeeds
    const retried = await postUssd(baseUrl, ussdHeaders, {
      sessionId: retrySession,
      phoneNumber: driver.phone,
      text: '4*1*1*2*1',
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.data.type, 'END');
    assert.ok(retried.body.data.response.includes('+30m total'));

    // Failed SMS after announcing still confirms announcement without claiming SMS was sent
    mock.restoreAll();
    const smsLoggedErrors: unknown[][] = [];
    mock.method(console, 'error', (...args: unknown[]) => {
      smsLoggedErrors.push(args);
    });
    setSmsSenderOverride(async () => {
      throw new Error(`Gateway timeout sending to ${driver.phone}`);
    });

    const { pageTokens, entry } = await findMenuEntry(
      baseUrl,
      ussdHeaders,
      driver.phone,
      '2',
      (e) => e.label.includes(`Gondar-${envCtx.tag} -> BahirDar-${envCtx.tag}`),
    );
    const annText = ['2', ...pageTokens, String(entry.number), '3', farDayMonth(), '0800', '1'].join('*');
    const smsFailSession = `ussd-smsfail-${uid()}`;

    const smsFailRes = await postUssd(baseUrl, ussdHeaders, {
      sessionId: smsFailSession,
      phoneNumber: driver.phone,
      text: annText,
    });
    assert.equal(smsFailRes.status, 200);
    assert.equal(smsFailRes.body.data.type, 'END');
    assert.ok(smsFailRes.body.data.response.includes('Trip announced'));
    assert.equal(/SMS.*sent/i.test(smsFailRes.body.data.response), false);
    assert.equal(smsLoggedErrors.length, 1);
    assert.equal(JSON.stringify(smsLoggedErrors).includes(driver.phone), false);

    // Repeating after SMS failure returns the same cached response instead of TRIP_OVERLAP
    const smsFailRepeat = await postUssd(baseUrl, ussdHeaders, {
      sessionId: smsFailSession,
      phoneNumber: driver.phone,
      text: annText,
    });
    assert.equal(smsFailRepeat.status, 200);
    assert.equal(smsFailRepeat.body.data.response, smsFailRes.body.data.response);
  });

  it('localizes every reply in AM and AO with no fixed English sentences', async () => {
    const envCtx = await createBaseHierarchy(ids);
    const now = Date.now();
    const tag = envCtx.tag;

    // Create 6 routes so 99. More appears in AM and AO
    const stationNames = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const stations: Array<Awaited<ReturnType<typeof createStation>>> = [];
    for (const s of stationNames) {
      stations.push(await createStation(ids, envCtx.region.id, `${s}-City-${tag}`, s));
    }
    const createdRoutes: Array<Awaited<ReturnType<typeof createRoute>>> = [];
    for (let i = 0; i < 6; i += 1) {
      const o = stations[i];
      const d = stations[i + 1];
      assert.ok(o && d);
      createdRoutes.push(await createRoute(ids, o.id, d.id, '300.00', 100));
    }

    for (const [langChoice, lang] of [
      ['2', 'AM'],
      ['3', 'AO'],
    ] as const) {
      const { driver, vehicle } = await createDriverAndVehicle(
        ids,
        envCtx.operator.id,
        envCtx.pinHash,
        { preferredLang: lang },
      );
      assert.ok(vehicle);

      // 1. Main menu, passenger hint, invalid option, driver menu, unregistered phone
      const mainRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-main-${uid()}`,
        phoneNumber: driver.phone,
        text: langChoice,
        serviceCode: '*842#',
      });
      assert.equal(mainRes.body.data.lang, lang);
      assertNoFixedEnglishSentence(mainRes.body.data.response, lang);

      const paxHintRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-pax-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(paxHintRes.body.data.response, lang);

      const wrongMainRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-wrong-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*9`,
        serviceCode: '*842#',
      });
      assert.equal(wrongMainRes.body.data.type, 'CON');
      assertNoFixedEnglishSentence(wrongMainRes.body.data.response, lang);

      const invalidRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-inv-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*9*9*9`,
        serviceCode: '*842#',
      });
      assert.equal(invalidRes.body.data.type, 'END');
      assertNoFixedEnglishSentence(invalidRes.body.data.response, lang);

      const unregRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-unreg-${uid()}`,
        phoneNumber: nextPhone(),
        text: `${langChoice}*4`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(unregRes.body.data.response, lang);

      const drvMenuRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-drv-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(drvMenuRes.body.data.response, lang);

      // 2. Option 1: Demand (day prompt, other date prompt, wrong date, paged demand with noDemand)
      const demandDayPrompt = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-demd-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(demandDayPrompt.body.data.response, lang);

      const demandDatePrompt = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-demdt-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*1*3`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(demandDatePrompt.body.data.response, lang);

      const demandWrongDate = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-demwd-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*1*3*3002`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(demandWrongDate.body.data.response, lang);

      const demandRes1 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-dem1-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*1*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(demandRes1.body.data.response, lang);

      const demandRes2 = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-dem2-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*1*1*99`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(demandRes2.body.data.response, lang);

      // 3. Option 3: No active trips
      const noTripsRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-notrip-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*3`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(noTripsRes.body.data.response, lang);

      // 4. Option 2: Route list (with More), day/time/confirm prompts, announce success, and failed SMS
      const routeListRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-rlist-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*2`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(routeListRes.body.data.response, lang);

      const { pageTokens, entry } = await findMenuEntry(
        baseUrl,
        ussdHeaders,
        driver.phone,
        `${langChoice}*4*2`,
        (e) => e.label.includes(`A-City-${tag} -> B-City-${tag}`),
        '*842#',
      );
      const routePrefix = [`${langChoice}`, '4', '2', ...pageTokens, String(entry.number)].join('*');

      const dayMenuRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-day-${uid()}`,
        phoneNumber: driver.phone,
        text: routePrefix,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(dayMenuRes.body.data.response, lang);

      const timeMenuRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-time-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*2`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(timeMenuRes.body.data.response, lang);

      const wrongTimeRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-wtime-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*3*${farDayMonth()}*abc`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(wrongTimeRes.body.data.response, lang);

      const passedTimeRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-ptime-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*1*0000`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(passedTimeRes.body.data.response, lang);

      const confirmMenuRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-conf-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*3*${farDayMonth()}*0800`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(confirmMenuRes.body.data.response, lang);

      const stopRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-stop-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*3*${farDayMonth()}*0800*2`,
        serviceCode: '*842#',
      });
      assert.equal(stopRes.body.data.type, 'END');
      assertNoFixedEnglishSentence(stopRes.body.data.response, lang);

      const annOkRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-annok-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*3*${farDayMonth()}*0800*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(annOkRes.body.data.response, lang);

      // TRIP_OVERLAP in AM/AO (overlapping tomorrow 08:00 with another tomorrow 08:00)
      const overlapRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-ovl-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*3*${farDayMonth()}*0800*1`,
        serviceCode: '*842#',
      });
      assert.equal(overlapRes.body.data.type, 'END');
      assertNoFixedEnglishSentence(overlapRes.body.data.response, lang);
      assert.ok(overlapRes.body.data.response.includes(`A-City-${tag} -> B-City-${tag}`));

      // Announce tomorrow 14:00 (non-overlapping) with SMS failure
      setSmsSenderOverride(async () => {
        throw new Error('SMS failed');
      });
      const mockErr = mock.method(console, 'error', () => {});
      const annSmsFailRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-smsf-${uid()}`,
        phoneNumber: driver.phone,
        text: `${routePrefix}*2*1400*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(annSmsFailRes.body.data.response, lang);
      assert.equal(annSmsFailRes.body.data.response === annOkRes.body.data.response, false);
      setSmsSenderOverride(null);
      mockErr.mock.restore();

      // 5. Option 3 with trips in different statuses (Announced, Approved, Delayed, Cancelled)
      const extraRoute = createdRoutes[1];
      assert.ok(extraRoute);
      for (const [idx, status] of (['Approved', 'Delayed', 'Cancelled'] as const).entries()) {
        const t = await db.orm.public.Trip.create({
          routeId: extraRoute.id,
          stationId: stations[1]!.id,
          driverId: driver.id,
          vehicleId: vehicle.id,
          plannedDeparture: new Date(now + (10 + idx * 5) * 60 * 60_000),
          status,
          isFlagged: false,
          updatedAt: new Date(),
        });
        ids.tripIds.push(t.id);
      }

      const myTripsRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-trips-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*3`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(myTripsRes.body.data.response, lang);

      // 6. Option 4: choose trip, delay/cancel prompts, delay reply, cancel confirmation & reply
      const opt4MenuRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-o4m-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(opt4MenuRes.body.data.response, lang);

      const opt4ActionMenu = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-o4a-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(opt4ActionMenu.body.data.response, lang);

      const delayLenMenu = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-dlen-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(delayLenMenu.body.data.response, lang);

      const delayReasonMenu = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-drea-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*1*2`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(delayReasonMenu.body.data.response, lang);

      const delayRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-del-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*1*2*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(delayRes.body.data.response, lang);

      const cancelReasonMenu = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-crea-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*2`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(cancelReasonMenu.body.data.response, lang);

      const cancelConfirmMenu = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-cconf-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*2*3`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(cancelConfirmMenu.body.data.response, lang);

      const cancelRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-can-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*2*3*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(cancelRes.body.data.response, lang);

      // 7. No valid vehicle, expired license, license before departure, permit before departure
      const noVehDriver = await createDriverAndVehicle(
        ids,
        envCtx.operator.id,
        envCtx.pinHash,
        {
          preferredLang: lang,
          permitExpiry: new Date(now - 60_000),
        },
      );
      const noVehRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-noveh-${uid()}`,
        phoneNumber: noVehDriver.driver.phone,
        text: `${langChoice}*4*2*1*2*0800`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(noVehRes.body.data.response, lang);

      const expLicDriver = await createDriverAndVehicle(
        ids,
        envCtx.operator.id,
        envCtx.pinHash,
        {
          preferredLang: lang,
          licenseExpiry: new Date(now - 60_000),
        },
      );
      const expLicRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-explic-${uid()}`,
        phoneNumber: expLicDriver.driver.phone,
        text: `${langChoice}*4*2*1*2*0800*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(expLicRes.body.data.response, lang);

      const shortLicDriver = await createDriverAndVehicle(
        ids,
        envCtx.operator.id,
        envCtx.pinHash,
        {
          preferredLang: lang,
          licenseExpiry: new Date(now + 60 * 60_000),
        },
      );
      const shortLicRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-shortlic-${uid()}`,
        phoneNumber: shortLicDriver.driver.phone,
        text: `${langChoice}*4*2*1*2*0800*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(shortLicRes.body.data.response, lang);

      const shortPermDriver = await createDriverAndVehicle(
        ids,
        envCtx.operator.id,
        envCtx.pinHash,
        {
          preferredLang: lang,
          permitExpiry: new Date(now + 60 * 60_000),
        },
      );
      const shortPermRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-shortperm-${uid()}`,
        phoneNumber: shortPermDriver.driver.phone,
        text: `${langChoice}*4*2*1*2*0800`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(shortPermRes.body.data.response, lang);

      // 8. INVALID_TRIP_STATE via concurrent status transition before transaction
      const origTx = db.transaction.bind(db);
      let cancelBeforeTx = true;
      mock.method(db, 'transaction', async (...args: Parameters<typeof db.transaction>) => {
        if (cancelBeforeTx) {
          cancelBeforeTx = false;
          await db.orm.public.Trip.where({ driverId: driver.id }).update({
            status: 'Cancelled',
            updatedAt: new Date(),
          });
        }
        return origTx(...args);
      });
      const invalidStateRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-invst-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*4*1*1*2*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(invalidStateRes.body.data.response, lang);
      mock.restoreAll();

      // 9. Unexpected error returns localized generic message
      const silentErr = mock.method(console, 'error', () => {});
      mock.method(db, 'transaction', async () => {
        throw new Error('Internal failure');
      });
      const genericErrRes = await postUssd(baseUrl, ussdHeaders, {
        sessionId: `l-gen-${uid()}`,
        phoneNumber: driver.phone,
        text: `${langChoice}*4*2*1*2*0800*1`,
        serviceCode: '*842#',
      });
      assertNoFixedEnglishSentence(genericErrRes.body.data.response, lang);
      silentErr.mock.restore();
      mock.restoreAll();

      // 10. All error codes translated without fixed English sentences
      const sampleErrors: AppError[] = [
        Errors.forbidden('LICENSE_EXPIRED', 'Driving license has expired.'),
        Errors.forbidden('LICENSE_EXPIRES_BEFORE_DEPARTURE', 'License expires before departure.'),
        Errors.forbidden('PERMIT_EXPIRED', 'Vehicle operating permit has expired.'),
        Errors.forbidden('PERMIT_EXPIRES_BEFORE_DEPARTURE', 'Permit expires before departure.'),
        Errors.conflict('TRIP_OVERLAP', 'Trip overlaps', {
          route: `A-City-${tag} -> B-City-${tag}`,
          startTimeEat: '2026-12-25 08:00 EAT',
        }),
        Errors.conflict('INVALID_TRIP_STATE', 'Invalid trip state'),
        Errors.notFound('ROUTE_NOT_FOUND', 'Route not found'),
        Errors.notFound('RETURN_ROUTE_NOT_FOUND', 'Return route not found'),
        Errors.badRequest('RETURN_TOO_EARLY', 'Return too early', {
          earliestReturnEat: '2026-12-25 10:00 EAT',
        }),
        Errors.forbidden('DRIVER_INACTIVE', 'Driver inactive'),
      ];
      for (const appErr of sampleErrors) {
        const translated = translateKnownUssdError(appErr, lang);
        assert.ok(translated, `Expected translation for ${appErr.code} in ${lang}`);
        assertNoFixedEnglishSentence(translated, lang);
      }
    }
  });
});
