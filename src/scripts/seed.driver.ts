import bcrypt from 'bcryptjs';
import { db } from '../config/db.js';
import {
  addDaysToEthiopianDate,
  getEthiopianDate,
  getEthiopianDayBounds,
} from '../utils/ethiopianTime.js';
import { splitFares } from '../utils/driverTax.js';
import { USUAL_SEAT_LAYOUTS } from '../utils/seatLayout.js';

async function findOrCreateRegion(name: string, code: string) {
  const existing = await db.orm.public.Region.where({ code }).first();
  if (existing) return existing;
  return db.orm.public.Region.create({ name, code, updatedAt: new Date() });
}

async function findOrCreateStation(name: string, city: string, regionId: string) {
  const existing = await db.orm.public.Station.where({ name, city }).first();
  if (existing) return existing;
  return db.orm.public.Station.create({
    name,
    city,
    regionId,
    isActive: true,
    updatedAt: new Date(),
  });
}

async function findOrCreateRoute(
  originStationId: string,
  destinationStationId: string,
  officialFare: string,
  distanceKm: number,
) {
  const existing = await db.orm.public.Route.where({
    originStationId,
    destinationStationId,
  }).first();
  if (existing) return existing;
  return db.orm.public.Route.create({
    originStationId,
    destinationStationId,
    officialFare,
    distanceKm,
    isActive: true,
    updatedAt: new Date(),
  });
}

async function purgeOrphanedTestRegions() {
  const regions = await db.orm.public.Region.all();
  for (const region of regions) {
    if (!region.name.startsWith('TestRegion-') && !region.code.startsWith('TR-')) {
      continue;
    }
    const stations = await db.orm.public.Station.where({ regionId: region.id }).all();
    const stationIds = new Set(stations.map((s) => s.id));
    const routes = (await db.orm.public.Route.all()).filter(
      (r) => stationIds.has(r.originStationId) || stationIds.has(r.destinationStationId),
    );
    const routeIds = new Set(routes.map((r) => r.id));

    const regMgrs = await db.orm.public.RegionalManager.where({ regionId: region.id }).all();
    const regMgrIds = new Set(regMgrs.map((m) => m.id));
    const stnMgrs = (await db.orm.public.StationManager.all()).filter(
      (m) => stationIds.has(m.stationId) || regMgrIds.has(m.registeredByRegionalId),
    );
    const stnMgrIds = new Set(stnMgrs.map((m) => m.id));
    const operators = (await db.orm.public.StationOperator.all()).filter(
      (o) => stationIds.has(o.assignedStationId) || stnMgrIds.has(o.registeredByManagerId),
    );
    const operatorIds = new Set(operators.map((o) => o.id));
    const drivers = (await db.orm.public.Driver.all()).filter((d) =>
      operatorIds.has(d.registeredByOperatorId),
    );
    const driverIds = new Set(drivers.map((d) => d.id));
    const vehicles = (await db.orm.public.Vehicle.all()).filter((v) =>
      driverIds.has(v.driverId),
    );
    const vehicleIds = new Set(vehicles.map((v) => v.id));

    const trips = (await db.orm.public.Trip.all()).filter(
      (t) =>
        driverIds.has(t.driverId) ||
        stationIds.has(t.stationId) ||
        routeIds.has(t.routeId) ||
        vehicleIds.has(t.vehicleId),
    );
    const tripIds = new Set(trips.map((t) => t.id));
    const reservations = (await db.orm.public.Reservation.all()).filter((r) =>
      tripIds.has(r.tripId),
    );
    const reservationIds = new Set(reservations.map((r) => r.id));

    const payments = (await db.orm.public.Payment.all()).filter(
      (p) =>
        reservationIds.has(p.reservationId) ||
        (p.collectedByOperatorId != null && operatorIds.has(p.collectedByOperatorId)),
    );
    for (const p of payments) await db.orm.public.Payment.where({ id: p.id }).delete();
    for (const r of reservations) await db.orm.public.Reservation.where({ id: r.id }).delete();
    for (const tr of (await db.orm.public.TripRequest.all()).filter((q) => routeIds.has(q.routeId))) {
      await db.orm.public.TripRequest.where({ id: tr.id }).delete();
    }
    for (const a of (await db.orm.public.Approval.all()).filter(
      (x) => tripIds.has(x.tripId) || operatorIds.has(x.operatorId),
    )) {
      await db.orm.public.Approval.where({ id: a.id }).delete();
    }
    for (const s of (await db.orm.public.DriverSettlement.all()).filter(
      (x) => tripIds.has(x.tripId) || driverIds.has(x.driverId) || operatorIds.has(x.operatorId),
    )) {
      await db.orm.public.DriverSettlement.where({ id: s.id }).delete();
    }
    for (const t of trips) await db.orm.public.Trip.where({ id: t.id }).delete();
    for (const v of vehicles) await db.orm.public.Vehicle.where({ id: v.id }).delete();
    for (const d of drivers) await db.orm.public.Driver.where({ id: d.id }).delete();
    for (const o of operators) await db.orm.public.StationOperator.where({ id: o.id }).delete();
    for (const sm of stnMgrs) await db.orm.public.StationManager.where({ id: sm.id }).delete();
    for (const rm of regMgrs) await db.orm.public.RegionalManager.where({ id: rm.id }).delete();
    for (const r of routes) await db.orm.public.Route.where({ id: r.id }).delete();
    for (const st of stations) await db.orm.public.Station.where({ id: st.id }).delete();
    await db.orm.public.Region.where({ id: region.id }).delete();

    for (const rm of regMgrs) {
      const fed = await db.orm.public.FederalManager.where({ id: rm.registeredByFedId }).first();
      if (fed && fed.email.endsWith('@safar.test')) {
        await db.orm.public.FederalManager.where({ id: fed.id }).delete();
      }
      const dev = await db.orm.public.Developer.where({ id: rm.registeredByDevId }).first();
      if (dev && dev.email.endsWith('@safar.test')) {
        await db.orm.public.Developer.where({ id: dev.id }).delete();
      }
    }
  }
}

async function seedDriverDemo() {
  await purgeOrphanedTestRegions();
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const passwordHash = await bcrypt.hash('SafarPass123', 10);
  const driverPinHash = await bcrypt.hash('123456', 10);

  const addisRegion = await findOrCreateRegion('Addis Ababa', 'AA');
  const sidamaRegion = await findOrCreateRegion('Sidama', 'SD');
  const oromiaRegion = await findOrCreateRegion('Oromia', 'OR');
  const amharaRegion = await findOrCreateRegion('Amhara', 'AM');

  const mercatoStation = await findOrCreateStation(
    'Mercato Bus Terminal',
    'Addis Ababa',
    addisRegion.id,
  );
  const hawassaStation = await findOrCreateStation(
    'Hawassa Central Terminal',
    'Hawassa',
    sidamaRegion.id,
  );
  const adamaStation = await findOrCreateStation(
    'Adama Bus Terminal',
    'Adama',
    oromiaRegion.id,
  );
  const bahirDarStation = await findOrCreateStation(
    'Bahir Dar Regional Terminal',
    'Bahir Dar',
    amharaRegion.id,
  );

  const aaHawassa = await findOrCreateRoute(mercatoStation.id, hawassaStation.id, '650.00', 275);
  const hawassaAa = await findOrCreateRoute(hawassaStation.id, mercatoStation.id, '650.00', 275);
  const aaAdama = await findOrCreateRoute(mercatoStation.id, adamaStation.id, '220.00', 99);
  const adamaAa = await findOrCreateRoute(adamaStation.id, mercatoStation.id, '220.00', 99);
  await findOrCreateRoute(mercatoStation.id, bahirDarStation.id, '980.00', 560);
  await findOrCreateRoute(bahirDarStation.id, mercatoStation.id, '980.00', 560);

  let dev = await db.orm.public.Developer.where({ email: 'lemi.dev@safar.gov.et' }).first();
  if (!dev) {
    dev = await db.orm.public.Developer.create({
      name: 'Lemi Gobena',
      phone: '+251911000001',
      email: 'lemi.dev@safar.gov.et',
      passwordHash,
      updatedAt: now,
    });
  }

  let fedMgr = await db.orm.public.FederalManager.where({ email: 'abel.fed@safar.gov.et' }).first();
  if (!fedMgr) {
    fedMgr = await db.orm.public.FederalManager.create({
      name: 'Abel Tezare',
      phone: '+251911000002',
      email: 'abel.fed@safar.gov.et',
      passwordHash,
      registeredByDevId: dev.id,
      updatedAt: now,
    });
  }

  let regMgr = await db.orm.public.RegionalManager.where({ email: 'hire.reg@safar.gov.et' }).first();
  if (!regMgr) {
    regMgr = await db.orm.public.RegionalManager.create({
      name: 'Hire Bikila',
      phone: '+251911000003',
      email: 'hire.reg@safar.gov.et',
      passwordHash,
      regionId: addisRegion.id,
      registeredByFedId: fedMgr.id,
      registeredByDevId: dev.id,
      updatedAt: now,
    });
  }

  let stnMgr = await db.orm.public.StationManager.where({ email: 'bekalu.stn@safar.gov.et' }).first();
  if (!stnMgr) {
    stnMgr = await db.orm.public.StationManager.create({
      name: 'Bekalu Addisu',
      phone: '+251911000004',
      email: 'bekalu.stn@safar.gov.et',
      passwordHash,
      stationId: mercatoStation.id,
      registeredByRegionalId: regMgr.id,
      updatedAt: now,
    });
  }

  let operator = await db.orm.public.StationOperator.where({ email: 'olit.op@safar.gov.et' }).first();
  if (!operator) {
    operator = await db.orm.public.StationOperator.create({
      name: 'Olit Oljira',
      phone: '+251911000005',
      email: 'olit.op@safar.gov.et',
      passwordHash,
      assignedStationId: mercatoStation.id,
      registeredByManagerId: stnMgr.id,
      updatedAt: now,
    });
  }

  let driver = await db.orm.public.Driver.where({ phone: '+251911482910' }).first();
  if (!driver) {
    driver = await db.orm.public.Driver.create({
      name: 'Fita Alemayehu',
      phone: '+251911482910',
      passwordHash: driverPinHash,
      preferredLang: 'EN',
      nationalId: 'NID-8842-1903',
      licenseNo: 'PSV-ETH-A-49201',
      licenseExpiry: nextYear,
      registeredByOperatorId: operator.id,
      assignedRouteId: aaHawassa.id,
      updatedAt: now,
    });
  }

  let vehicle = await db.orm.public.Vehicle.where({ plateNo: 'ET-3-B4821' }).first();
  if (!vehicle) {
    vehicle = await db.orm.public.Vehicle.create({
      plateNo: 'ET-3-B4821',
      vehicleType: 'MinibusHighRoof',
      seatCapacity: 15,
      seatLayout: USUAL_SEAT_LAYOUTS.MinibusHighRoof ?? null,
      permitExpiry: nextYear,
      driverId: driver.id,
      updatedAt: now,
    });
  }

  let passenger = await db.orm.public.Passenger.where({ phone: '+251911223344' }).first();
  if (!passenger) {
    passenger = await db.orm.public.Passenger.create({
      name: 'Abebe Bikila',
      phone: '+251911223344',
      passwordHash,
      preferredLang: 'EN',
      updatedAt: now,
    });
  }

  const clampToDay = (targetMs: number, dayEndMs: number) =>
    new Date(Math.min(targetMs, dayEndMs - 1_000));

  const todayEt = getEthiopianDate(now);
  const todayBounds = getEthiopianDayBounds(todayEt);
  const todayStart = todayBounds.start.getTime();
  const todayEnd = todayBounds.end.getTime();
  const dayToken = todayEt.slice(2).replaceAll('-', '');

  const existingTrips = await db.orm.public.Trip.where({ driverId: driver.id }).all();
  if (existingTrips.length === 0) {
    const dep = clampToDay(now.getTime() + 2 * 60 * 60_000, todayEnd);
    const trip = await db.orm.public.Trip.create({
      routeId: aaHawassa.id,
      stationId: mercatoStation.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
      plannedDeparture: dep,
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });

    await db.orm.public.Approval.create({
      tripId: trip.id,
      operatorId: operator.id,
      approvalCode: 'APR-1904',
      capabilityPassed: true,
      decision: 'Approved',
      decidedAt: now,
    });

    const res1 = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: passenger.id,
      seatNo: 1,
      bookingCode: 'SFR-9012',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    await db.orm.public.Payment.create({
      reservationId: res1.id,
      amount: '650.00',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: 'TB-SEED-9012',
      updatedAt: now,
    });

    const res2 = await db.orm.public.Reservation.create({
      tripId: trip.id,
      walkInName: 'Selamawit Tadesse',
      walkInPhone: '+251911998877',
      seatNo: 2,
      bookingCode: 'WLK-4410',
      channel: 'WalkIn',
      status: 'Confirmed',
      updatedAt: now,
    });

    await db.orm.public.Payment.create({
      reservationId: res2.id,
      amount: '650.00',
      method: 'OperatorCash',
      status: 'Paid',
      collectedByOperatorId: operator.id,
      updatedAt: now,
    });

    await db.orm.public.DriverSettlement.create({
      tripId: trip.id,
      driverId: driver.id,
      operatorId: operator.id,
      amount: (splitFares(130000).driverCents / 100).toFixed(2),
      settledAt: now,
    });
  }

  const existingRequests = await db.orm.public.TripRequest.where({ passengerId: passenger.id }).all();
  const hasTodayRequests = existingRequests.some((r) => {
    const ts = r.requestedDate.getTime();
    return ts >= todayStart && ts < todayEnd;
  });

  if (!hasTodayRequests) {
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: aaHawassa.id,
      requestedDate: clampToDay(now.getTime() + 2 * 60 * 60_000, todayEnd),
      seatsRequested: 14,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: hawassaAa.id,
      requestedDate: clampToDay(now.getTime() + 4 * 60 * 60_000, todayEnd),
      seatsRequested: 9,
      channel: 'USSD',
    });
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: aaAdama.id,
      requestedDate: clampToDay(now.getTime() + 3 * 60 * 60_000, todayEnd),
      seatsRequested: 10,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: adamaAa.id,
      requestedDate: clampToDay(now.getTime() + 5 * 60 * 60_000, todayEnd),
      seatsRequested: 6,
      channel: 'Web',
    });
  }

  const tomorrowEt = addDaysToEthiopianDate(todayEt, 1);
  const tomorrowBounds = getEthiopianDayBounds(tomorrowEt);
  const tomorrowStart = tomorrowBounds.start.getTime();
  const tomorrowEnd = tomorrowBounds.end.getTime();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60_000);
  const hasTomorrowRequests = existingRequests.some((r) => {
    const ts = r.requestedDate.getTime();
    return ts >= tomorrowStart && ts < tomorrowEnd;
  });

  if (!hasTomorrowRequests) {
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: aaHawassa.id,
      requestedDate: clampToDay(tomorrow.getTime(), tomorrowEnd),
      seatsRequested: 11,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: hawassaAa.id,
      requestedDate: clampToDay(tomorrow.getTime() + 2 * 60 * 60_000, tomorrowEnd),
      seatsRequested: 7,
      channel: 'USSD',
    });
  }

  const driverTripsAfter = await db.orm.public.Trip.where({ driverId: driver.id })
    .include('reservations')
    .all();
  const hasBookedTodayTrip = driverTripsAfter.some((t) => {
    const ts = t.plannedDeparture.getTime();
    return (
      ts >= todayStart &&
      ts < todayEnd &&
      t.status !== 'Cancelled' &&
      t.reservations.length > 0
    );
  });
  const existingTodayApproval = await db.orm.public.Approval.where({
    approvalCode: `APR-${dayToken}`,
  }).first();

  if (!hasBookedTodayTrip && !existingTodayApproval) {
    const durationMs = 275 / 50 * 3_600_000;
    let candidateStartMs = clampToDay(now.getTime() + 2 * 60 * 60_000, todayEnd).getTime();
    for (const existing of driverTripsAfter) {
      if (['Cancelled', 'Rejected', 'Arrived'].includes(existing.status)) continue;
      const existingStart = existing.plannedDeparture.getTime();
      const existingEnd = existingStart + durationMs;
      if (candidateStartMs < existingEnd && existingStart < candidateStartMs + durationMs) {
        candidateStartMs = existingEnd;
      }
    }

    if (candidateStartMs < todayEnd) {
      const todayTrip = await db.orm.public.Trip.create({
        routeId: aaHawassa.id,
        stationId: mercatoStation.id,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(candidateStartMs),
        status: 'Boarding',
        isFlagged: false,
        updatedAt: now,
      });
      await db.orm.public.Approval.create({
        tripId: todayTrip.id,
        operatorId: operator.id,
        approvalCode: `APR-${dayToken}`,
        capabilityPassed: true,
        decision: 'Approved',
        decidedAt: now,
      });
      const r1 = await db.orm.public.Reservation.create({
        tripId: todayTrip.id,
        passengerId: passenger.id,
        seatNo: 1,
        bookingCode: `SFR-${dayToken}1`,
        channel: 'Mobile',
        status: 'Confirmed',
        updatedAt: now,
      });
      await db.orm.public.Payment.create({
        reservationId: r1.id,
        amount: '650.00',
        method: 'MobileMoney',
        status: 'Paid',
        txRef: `TB-${dayToken}-01`,
        updatedAt: now,
      });
      const r2 = await db.orm.public.Reservation.create({
        tripId: todayTrip.id,
        walkInName: 'Selamawit Tadesse',
        walkInPhone: '+251911998877',
        seatNo: 2,
        bookingCode: `WLK-${dayToken}2`,
        channel: 'WalkIn',
        status: 'Confirmed',
        updatedAt: now,
      });
      await db.orm.public.Payment.create({
        reservationId: r2.id,
        amount: '650.00',
        method: 'OperatorCash',
        status: 'Paid',
        collectedByOperatorId: operator.id,
        updatedAt: now,
      });
    }
  }

  console.log('Seeded Safar driver demo dataset successfully.');
  console.log(`Driver: ${driver.name} (${driver.phone}) | PIN: 123456 | Vehicle: ${vehicle.plateNo}`);
}

seedDriverDemo()
  .catch((err) => {
    console.error('Driver seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.close();
  });
