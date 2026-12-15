import bcrypt from 'bcryptjs';
import { db } from '../config/db.js';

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

async function seedDriverDemo() {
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
  await findOrCreateRoute(mercatoStation.id, adamaStation.id, '220.00', 99);
  await findOrCreateRoute(adamaStation.id, mercatoStation.id, '220.00', 99);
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
      updatedAt: now,
    });
  }

  let vehicle = await db.orm.public.Vehicle.where({ plateNo: 'ET-3-B4821' }).first();
  if (!vehicle) {
    vehicle = await db.orm.public.Vehicle.create({
      plateNo: 'ET-3-B4821',
      seatCapacity: 44,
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

  const existingTrips = await db.orm.public.Trip.where({ driverId: driver.id }).all();
  if (existingTrips.length === 0) {
    const dep = new Date(now.getTime() + 2 * 60 * 60_000);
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
      amount: '1170.00',
      settledAt: now,
    });
  }

  const existingRequests = await db.orm.public.TripRequest.where({ passengerId: passenger.id }).all();
  if (existingRequests.length === 0) {
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: aaHawassa.id,
      requestedDate: new Date(now.getTime() + 3 * 60 * 60_000),
      seatsRequested: 6,
      channel: 'Mobile',
    });
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: hawassaAa.id,
      requestedDate: new Date(now.getTime() + 5 * 60 * 60_000),
      seatsRequested: 4,
      channel: 'USSD',
    });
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
