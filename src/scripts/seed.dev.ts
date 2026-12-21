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

async function seed() {
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const passwordHash = await bcrypt.hash('SafarPass123', 10);

  // Regions
  const addisRegion = await findOrCreateRegion('Addis Ababa', 'AA');
  const sidamaRegion = await findOrCreateRegion('Sidama', 'SD');
  const amharaRegion = await findOrCreateRegion('Amhara', 'AM');
  const oromiaRegion = await findOrCreateRegion('Oromia', 'OR');

  // Stations
  const aaStation = await findOrCreateStation(
    'Meskel Square Bus Terminal',
    'Addis Ababa',
    addisRegion.id,
  );
  const hawassaStation = await findOrCreateStation(
    'Hawassa Central Terminal',
    'Hawassa',
    sidamaRegion.id,
  );
  const bahirDarStation = await findOrCreateStation(
    'Bahir Dar Regional Terminal',
    'Bahir Dar',
    amharaRegion.id,
  );
  const adamaStation = await findOrCreateStation(
    'Adama Bus Terminal',
    'Adama',
    oromiaRegion.id,
  );

  // Minimal staff chain required by Driver/Trip FKs
  let dev = await db.orm.public.Developer.where({ email: 'dev@safar.local' }).first();
  if (!dev) {
    dev = await db.orm.public.Developer.create({
      name: 'Safar Dev Admin',
      phone: '+251900000001',
      email: 'dev@safar.local',
      passwordHash,
      updatedAt: now,
    });
  }

  let lemiDev = await db.orm.public.Developer.where({
    email: 'lemi.dev@safar.gov.et',
  }).first();
  if (!lemiDev) {
    lemiDev = await db.orm.public.Developer.create({
      name: 'Lemi Gobena',
      phone: '+251900000011',
      email: 'lemi.dev@safar.gov.et',
      passwordHash,
      preferredLang: 'EN',
      readOnlyAccess: true,
      updatedAt: now,
    });
  }

  let federalMgr = await db.orm.public.FederalManager.where({
    email: 'solomon.mol@safar.gov.et',
  }).first();
  if (!federalMgr) {
    federalMgr = await db.orm.public.FederalManager.create({
      name: 'Dr. Solomon Mengistu',
      phone: '+251900000401',
      email: 'solomon.mol@safar.gov.et',
      passwordHash,
      registeredByDevId: lemiDev.id,
      updatedAt: now,
    });
  }

  let regionalMgr = await db.orm.public.RegionalManager.where({
    email: 'regional.aa@safar.local',
  }).first();
  if (!regionalMgr) {
    regionalMgr = await db.orm.public.RegionalManager.create({
      name: 'AA Regional Manager',
      phone: '+251900000002',
      email: 'regional.aa@safar.local',
      passwordHash,
      regionId: addisRegion.id,
      registeredByDevId: dev.id,
      updatedAt: now,
    });
  }

  let stationMgr = await db.orm.public.StationManager.where({
    email: 'station.aa@safar.local',
  }).first();
  if (!stationMgr) {
    stationMgr = await db.orm.public.StationManager.create({
      name: 'Meskel Station Manager',
      phone: '+251900000003',
      email: 'station.aa@safar.local',
      passwordHash,
      stationId: aaStation.id,
      registeredByRegionalId: regionalMgr.id,
      updatedAt: now,
    });
  }

  let operator = await db.orm.public.StationOperator.where({
    email: 'operator.aa@safar.local',
  }).first();
  if (!operator) {
    operator = await db.orm.public.StationOperator.create({
      name: 'Meskel Station Operator',
      phone: '+251900000004',
      email: 'operator.aa@safar.local',
      passwordHash,
      assignedStationId: aaStation.id,
      registeredByManagerId: stationMgr.id,
      updatedAt: now,
    });
  }

  // Demo Passenger (for Flutter / manual testing)
  let demoPassenger = await db.orm.public.Passenger.where({
    phone: '+251911000001',
  }).first();
  if (!demoPassenger) {
    demoPassenger = await db.orm.public.Passenger.create({
      name: 'Demo Passenger',
      phone: '+251911000001',
      passwordHash,
      preferredLang: 'EN',
      updatedAt: now,
    });
  }

  // Routes matching Safar_Passenger_Mobile mock corridors
  const routeHawassa = await findOrCreateRoute(aaStation.id, hawassaStation.id, '650.00', 275);
  const routeBahirDar = await findOrCreateRoute(aaStation.id, bahirDarStation.id, '1200.00', 565);
  const routeAdama = await findOrCreateRoute(aaStation.id, adamaStation.id, '220.00', 99);

  const fleet = [
    {
      driverName: 'Dawit Bekele',
      driverPhone: '+251912000001',
      nationalId: 'ET-NID-10001',
      licenseNo: 'ET-LIC-10001',
      plateNo: 'AA-3-48210',
      seatCapacity: 44,
      routeId: routeHawassa.id,
      hoursAhead: 6,
      status: 'Boarding' as const,
    },
    {
      driverName: 'Getachew Alemu',
      driverPhone: '+251912000002',
      nationalId: 'ET-NID-10002',
      licenseNo: 'ET-LIC-10002',
      plateNo: 'OR-3-19044',
      seatCapacity: 45,
      routeId: routeBahirDar.id,
      hoursAhead: 12,
      status: 'Announced' as const,
    },
    {
      driverName: 'Tadesse Girma',
      driverPhone: '+251912000003',
      nationalId: 'ET-NID-10003',
      licenseNo: 'ET-LIC-10003',
      plateNo: 'OR-2-77412',
      seatCapacity: 15,
      routeId: routeAdama.id,
      hoursAhead: 3,
      status: 'Boarding' as const,
    },
  ];

  const seededTrips: Array<{ id: string; plateNo: string; status: string }> = [];

  for (const item of fleet) {
    let driver = await db.orm.public.Driver.where({ licenseNo: item.licenseNo }).first();
    if (!driver) {
      driver = await db.orm.public.Driver.create({
        name: item.driverName,
        phone: item.driverPhone,
        passwordHash,
        nationalId: item.nationalId,
        licenseNo: item.licenseNo,
        licenseExpiry: nextYear,
        registeredByOperatorId: operator.id,
        updatedAt: now,
      });
    }

    let vehicle = await db.orm.public.Vehicle.where({ plateNo: item.plateNo }).first();
    if (!vehicle) {
      vehicle = await db.orm.public.Vehicle.create({
        plateNo: item.plateNo,
        seatCapacity: item.seatCapacity,
        permitExpiry: nextYear,
        driverId: driver.id,
        updatedAt: now,
      });
    }

    let trip = await db.orm.public.Trip.where({
      routeId: item.routeId,
      vehicleId: vehicle.id,
    }).first();
    if (!trip) {
      trip = await db.orm.public.Trip.create({
        routeId: item.routeId,
        stationId: aaStation.id,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(now.getTime() + item.hoursAhead * 60 * 60_000),
        status: item.status,
        updatedAt: now,
      });
    }

    seededTrips.push({ id: trip.id, plateNo: vehicle.plateNo, status: trip.status });
  }

  console.log('Seed completed cleanly:');
  console.log(`  Demo Passenger: ${demoPassenger.phone} / SafarPass123`);
  console.log('  Trips:', seededTrips);
}

seed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.close();
  });
