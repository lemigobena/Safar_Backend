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
  updatedByFederalId?: string,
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
    ...(updatedByFederalId ? { updatedByFederalId } : {}),
    updatedAt: new Date(),
  });
}

async function seed() {
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const passwordHash = await bcrypt.hash('SafarPass123', 10);

  // =========================================================================
  // 1. Regions (8 major Ethiopian regions / city administrations)
  // =========================================================================
  const regionSeeds = [
    { name: 'Addis Ababa', code: 'AA' },
    { name: 'Oromia', code: 'OR' },
    { name: 'Amhara', code: 'AM' },
    { name: 'Sidama', code: 'SD' },
    { name: 'Tigray', code: 'TG' },
    { name: 'Somali', code: 'SM' },
    { name: 'South Ethiopia', code: 'SE' },
    { name: 'Dire Dawa', code: 'DD' },
  ];
  const regions: Record<string, Awaited<ReturnType<typeof findOrCreateRegion>>> = {};
  for (const r of regionSeeds) {
    regions[r.code] = await findOrCreateRegion(r.name, r.code);
  }

  // =========================================================================
  // 2. Major Intercity Bus Terminals (10 stations)
  // =========================================================================
  const stationSeeds = [
    { key: 'aa_meskel', name: 'Meskel Square Bus Terminal', city: 'Addis Ababa', region: 'AA' },
    { key: 'aa_mercato', name: 'Mercato Autobus Tera', city: 'Addis Ababa', region: 'AA' },
    { key: 'adama', name: 'Adama Bus Terminal', city: 'Adama', region: 'OR' },
    { key: 'jimma', name: 'Jimma Regional Terminal', city: 'Jimma', region: 'OR' },
    { key: 'hawassa', name: 'Hawassa Central Terminal', city: 'Hawassa', region: 'SD' },
    { key: 'bahir_dar', name: 'Bahir Dar Regional Terminal', city: 'Bahir Dar', region: 'AM' },
    { key: 'gondar', name: 'Gondar Bus Terminal', city: 'Gondar', region: 'AM' },
    { key: 'mekelle', name: 'Mekelle Regional Terminal', city: 'Mekelle', region: 'TG' },
    { key: 'jijiga', name: 'Jijiga Central Terminal', city: 'Jijiga', region: 'SM' },
    { key: 'dire_dawa', name: 'Dire Dawa Bus Terminal', city: 'Dire Dawa', region: 'DD' },
  ];
  const stations: Record<string, Awaited<ReturnType<typeof findOrCreateStation>>> = {};
  for (const s of stationSeeds) {
    stations[s.key] = await findOrCreateStation(s.name, s.city, regions[s.region]!.id);
  }

  // =========================================================================
  // 3. Developers (2)
  // =========================================================================
  let dev = await db.orm.public.Developer.where({ email: 'dev@safar.local' }).first();
  if (!dev) {
    dev = await db.orm.public.Developer.create({
      name: 'Safar Dev Admin',
      phone: '+251900000001',
      email: 'dev@safar.local',
      passwordHash,
      readOnlyAccess: false,
      updatedAt: now,
    });
  }

  let lemiDev = await db.orm.public.Developer.where({ email: 'lemi.dev@safar.gov.et' }).first();
  if (!lemiDev) {
    lemiDev = await db.orm.public.Developer.create({
      name: 'Lemi Gobena',
      phone: '+251900000011',
      email: 'lemi.dev@safar.gov.et',
      passwordHash,
      preferredLang: 'EN',
      readOnlyAccess: false,
      updatedAt: now,
    });
  }

  // =========================================================================
  // 4. Federal Managers (2 — Ministry of Logistics)
  // =========================================================================
  const fedSeeds = [
    { name: 'Dr. Solomon Mengistu', email: 'solomon.mol@safar.gov.et', phone: '+251911000401', lang: 'EN' as const },
    { name: 'W/ro Mekdes Tadesse', email: 'mekdes.mol@safar.gov.et', phone: '+251911000402', lang: 'AM' as const },
  ];
  const federalManagers = [];
  for (const f of fedSeeds) {
    let existing = await db.orm.public.FederalManager.where({ email: f.email }).first();
    if (!existing) {
      existing = await db.orm.public.FederalManager.create({
        name: f.name,
        phone: f.phone,
        email: f.email,
        passwordHash,
        preferredLang: f.lang,
        registeredByDevId: lemiDev.id,
        updatedAt: now,
      });
    }
    federalManagers.push(existing);
  }
  const primaryFed = federalManagers[0]!;

  // =========================================================================
  // 5. Regional Managers (6 covering major corridors)
  // =========================================================================
  const rmSeeds = [
    { key: 'AA', name: 'AA Regional Manager', email: 'regional.aa@safar.local', phone: '+251900000002', region: 'AA', lang: 'AM' as const },
    { key: 'OR', name: 'Chaltu Lemma', email: 'chaltu.rm@safar.gov.et', phone: '+251911000501', region: 'OR', lang: 'AO' as const },
    { key: 'AM', name: 'Tewodros Ayele', email: 'tewodros.rm@safar.gov.et', phone: '+251911000502', region: 'AM', lang: 'AM' as const },
    { key: 'SD', name: 'Dagnachew Wotango', email: 'dagnachew.rm@safar.gov.et', phone: '+251911000503', region: 'SD', lang: 'EN' as const },
    { key: 'TG', name: 'Berhane Gebru', email: 'berhane.rm@safar.gov.et', phone: '+251911000504', region: 'TG', lang: 'EN' as const },
    { key: 'DD', name: 'Halima Yusuf', email: 'halima.rm@safar.gov.et', phone: '+251911000505', region: 'DD', lang: 'AO' as const },
  ];
  const rms: Record<string, NonNullable<Awaited<ReturnType<typeof db.orm.public.RegionalManager.first>>>> = {};
  for (const r of rmSeeds) {
    let existing = await db.orm.public.RegionalManager.where({ email: r.email }).first();
    if (!existing) {
      existing = await db.orm.public.RegionalManager.create({
        name: r.name,
        phone: r.phone,
        email: r.email,
        passwordHash,
        regionId: regions[r.region]!.id,
        registeredByDevId: lemiDev.id,
        preferredLang: r.lang,
        updatedAt: now,
      });
    }
    rms[r.key] = existing;
  }

  // =========================================================================
  // 6. Station Managers (6)
  // =========================================================================
  const smSeeds = [
    { key: 'aa_meskel', name: 'Meskel Station Manager', email: 'station.aa@safar.local', phone: '+251900000003', station: 'aa_meskel', rm: 'AA', lang: 'AM' as const },
    { key: 'aa_mercato', name: 'Birhanu Tesfaye', email: 'station.mercato@safar.gov.et', phone: '+251911000602', station: 'aa_mercato', rm: 'AA', lang: 'AM' as const },
    { key: 'adama', name: 'Adama Station Manager', email: 'station.adama@safar.gov.et', phone: '+251900000023', station: 'adama', rm: 'OR', lang: 'AO' as const },
    { key: 'hawassa', name: 'Samson Bekele', email: 'station.hawassa@safar.gov.et', phone: '+251911000604', station: 'hawassa', rm: 'SD', lang: 'EN' as const },
    { key: 'bahir_dar', name: 'Alemayehu Worku', email: 'station.bd@safar.gov.et', phone: '+251911000605', station: 'bahir_dar', rm: 'AM', lang: 'AM' as const },
    { key: 'dire_dawa', name: 'Faysal Ahmed', email: 'station.dd@safar.gov.et', phone: '+251911000606', station: 'dire_dawa', rm: 'DD', lang: 'AO' as const },
  ];
  const sms: Record<string, NonNullable<Awaited<ReturnType<typeof db.orm.public.StationManager.first>>>> = {};
  for (const s of smSeeds) {
    let existing = await db.orm.public.StationManager.where({ email: s.email }).first();
    if (!existing) {
      existing = await db.orm.public.StationManager.create({
        name: s.name,
        phone: s.phone,
        email: s.email,
        passwordHash,
        stationId: stations[s.station]!.id,
        registeredByRegionalId: rms[s.rm]!.id,
        preferredLang: s.lang,
        updatedAt: now,
      });
    }
    sms[s.key] = existing;
  }

  // =========================================================================
  // 7. Station Operators (8)
  // =========================================================================
  const opSeeds = [
    { key: 'aa_meskel', name: 'Meskel Station Operator', email: 'operator.aa@safar.local', phone: '+251900000004', station: 'aa_meskel', sm: 'aa_meskel', lang: 'AM' as const },
    { key: 'aa_meskel_2', name: 'Tigist Hailu', email: 'tigist.op@safar.gov.et', phone: '+251911000702', station: 'aa_meskel', sm: 'aa_meskel', lang: 'EN' as const },
    { key: 'aa_mercato', name: 'Ephrem Assefa', email: 'operator.mercato@safar.gov.et', phone: '+251911000703', station: 'aa_mercato', sm: 'aa_mercato', lang: 'AM' as const },
    { key: 'adama', name: 'Adama Terminal Operator', email: 'operator.adama@safar.gov.et', phone: '+251900000024', station: 'adama', sm: 'adama', lang: 'AO' as const },
    { key: 'adama_2', name: 'Lensa Tolera', email: 'lensa.op@safar.gov.et', phone: '+251911000705', station: 'adama', sm: 'adama', lang: 'AO' as const },
    { key: 'hawassa', name: 'Hiwot Mamo', email: 'operator.hawassa@safar.gov.et', phone: '+251911000706', station: 'hawassa', sm: 'hawassa', lang: 'EN' as const },
    { key: 'bahir_dar', name: 'Genet Mulatu', email: 'operator.bd@safar.gov.et', phone: '+251911000707', station: 'bahir_dar', sm: 'bahir_dar', lang: 'AM' as const },
    { key: 'dire_dawa', name: 'Nuredin Omar', email: 'operator.dd@safar.gov.et', phone: '+251911000708', station: 'dire_dawa', sm: 'dire_dawa', lang: 'AO' as const },
  ];
  const ops: Record<string, NonNullable<Awaited<ReturnType<typeof db.orm.public.StationOperator.first>>>> = {};
  for (const o of opSeeds) {
    let existing = await db.orm.public.StationOperator.where({ email: o.email }).first();
    if (!existing) {
      existing = await db.orm.public.StationOperator.create({
        name: o.name,
        phone: o.phone,
        email: o.email,
        passwordHash,
        assignedStationId: stations[o.station]!.id,
        registeredByManagerId: sms[o.sm]!.id,
        preferredLang: o.lang,
        updatedAt: now,
      });
    }
    ops[o.key] = existing;
  }

  // =========================================================================
  // 8. Passengers (24 across EN, AM, AO)
  // =========================================================================
  const passengerSeeds: Array<{ name: string; phone: string; preferredLang: 'EN' | 'AM' | 'AO' }> = [
    { name: 'Demo Passenger', phone: '+251911000001', preferredLang: 'EN' },
    { name: 'Abebe Kebede', phone: '+251911100002', preferredLang: 'AM' },
    { name: 'Bontu Tadesse', phone: '+251911100003', preferredLang: 'AO' },
    { name: 'Selamawit Desta', phone: '+251911100004', preferredLang: 'AM' },
    { name: 'Yonas Mulugeta', phone: '+251911100005', preferredLang: 'EN' },
    { name: 'Hanna Bekele', phone: '+251911100006', preferredLang: 'AM' },
    { name: 'Gemechu Dinka', phone: '+251911100007', preferredLang: 'AO' },
    { name: 'Meron Hailu', phone: '+251911100008', preferredLang: 'EN' },
    { name: 'Fekadu Regassa', phone: '+251911100009', preferredLang: 'AO' },
    { name: 'Rahel Getahun', phone: '+251911100010', preferredLang: 'AM' },
    { name: 'Samuel Tesfaye', phone: '+251911100011', preferredLang: 'EN' },
    { name: 'Amina Hassan', phone: '+251911100012', preferredLang: 'AO' },
    { name: 'Zelalem Mengistu', phone: '+251911100013', preferredLang: 'AM' },
    { name: 'Bethlehem Girma', phone: '+251911100014', preferredLang: 'EN' },
    { name: 'Obsa Kebede', phone: '+251911100015', preferredLang: 'AO' },
    { name: 'Meklit Alemu', phone: '+251911100016', preferredLang: 'AM' },
    { name: 'Robel Solomon', phone: '+251911100017', preferredLang: 'EN' },
    { name: 'Chala Gemeda', phone: '+251911100018', preferredLang: 'AO' },
    { name: 'Aster Fisseha', phone: '+251911100019', preferredLang: 'AM' },
    { name: 'Daniel Kassa', phone: '+251911100020', preferredLang: 'EN' },
    { name: 'Kule Boru', phone: '+251911100021', preferredLang: 'AO' },
    { name: 'Meseret Tilahun', phone: '+251911100022', preferredLang: 'AM' },
    { name: 'Natnael Dereje', phone: '+251911100023', preferredLang: 'EN' },
    { name: 'Sifan Abera', phone: '+251911100024', preferredLang: 'AO' },
  ];
  const passengers = [];
  for (const ps of passengerSeeds) {
    let p = await db.orm.public.Passenger.where({ phone: ps.phone }).first();
    if (!p) {
      p = await db.orm.public.Passenger.create({
        name: ps.name,
        phone: ps.phone,
        passwordHash,
        preferredLang: ps.preferredLang,
        updatedAt: now,
      });
    }
    passengers.push(p);
  }

  // =========================================================================
  // 9. Intercity Routes (10 realistic corridors & official fares)
  // =========================================================================
  const routeDefs = [
    { key: 'aa_hw', from: 'aa_meskel', to: 'hawassa', fare: '650.00', km: 275 },
    { key: 'aa_bd', from: 'aa_meskel', to: 'bahir_dar', fare: '1200.00', km: 565 },
    { key: 'aa_ad', from: 'aa_meskel', to: 'adama', fare: '220.00', km: 99 },
    { key: 'ad_aa', from: 'adama', to: 'aa_meskel', fare: '220.00', km: 99 },
    { key: 'aa_jm', from: 'aa_mercato', to: 'jimma', fare: '820.00', km: 352 },
    { key: 'aa_dd', from: 'aa_mercato', to: 'dire_dawa', fare: '1150.00', km: 515 },
    { key: 'aa_gd', from: 'aa_mercato', to: 'gondar', fare: '1550.00', km: 728 },
    { key: 'aa_mk', from: 'aa_meskel', to: 'mekelle', fare: '1650.00', km: 783 },
    { key: 'aa_jj', from: 'aa_mercato', to: 'jijiga', fare: '1380.00', km: 628 },
    { key: 'bd_gd', from: 'bahir_dar', to: 'gondar', fare: '390.00', km: 180 },
  ];
  const routes: Record<string, Awaited<ReturnType<typeof findOrCreateRoute>>> = {};
  for (const rd of routeDefs) {
    routes[rd.key] = await findOrCreateRoute(
      stations[rd.from]!.id,
      stations[rd.to]!.id,
      rd.fare,
      rd.km,
      primaryFed.id,
    );
  }

  // =========================================================================
  // 10. Drivers, Vehicles & Trips (12 drivers/vehicles, 12+ trips across all statuses)
  // =========================================================================
  const fleet = [
    { driverName: 'Dawit Bekele', phone: '+251912000001', nid: 'ET-NID-10001', lic: 'ET-LIC-10001', plate: 'AA-3-48210', cap: 44, route: 'aa_hw', station: 'aa_meskel', op: 'aa_meskel', hrs: 6, status: 'Boarding' as const, fare: '650.00', flagged: false, note: null },
    { driverName: 'Getachew Alemu', phone: '+251912000002', nid: 'ET-NID-10002', lic: 'ET-LIC-10002', plate: 'OR-3-19044', cap: 45, route: 'aa_bd', station: 'aa_meskel', op: 'aa_meskel', hrs: 12, status: 'Announced' as const, fare: '1200.00', flagged: true, note: 'Awaiting operator capability check' },
    { driverName: 'Tadesse Girma', phone: '+251912000003', nid: 'ET-NID-10003', lic: 'ET-LIC-10003', plate: 'OR-2-77412', cap: 15, route: 'aa_ad', station: 'aa_meskel', op: 'aa_meskel', hrs: 3, status: 'Approved' as const, fare: '220.00', flagged: false, note: null },
    { driverName: 'Mulugeta Negash', phone: '+251912000004', nid: 'ET-NID-10004', lic: 'ET-LIC-10004', plate: 'AA-3-51209', cap: 44, route: 'aa_hw', station: 'aa_meskel', op: 'aa_meskel', hrs: -4, status: 'Departed' as const, fare: '650.00', flagged: false, note: null },
    { driverName: 'Kebede Tolosa', phone: '+251912000005', nid: 'ET-NID-10005', lic: 'ET-LIC-10005', plate: 'OR-3-63011', cap: 40, route: 'ad_aa', station: 'adama', op: 'adama', hrs: 5, status: 'Boarding' as const, fare: '220.00', flagged: false, note: null },
    { driverName: 'Solomon Fikre', phone: '+251912000006', nid: 'ET-NID-10006', lic: 'ET-LIC-10006', plate: 'AA-3-71204', cap: 45, route: 'aa_jm', station: 'aa_mercato', op: 'aa_mercato', hrs: 8, status: 'Boarding' as const, fare: '820.00', flagged: false, note: null },
    { driverName: 'Yared Tekle', phone: '+251912000007', nid: 'ET-NID-10007', lic: 'ET-LIC-10007', plate: 'DD-2-20419', cap: 45, route: 'aa_dd', station: 'aa_mercato', op: 'aa_mercato', hrs: -10, status: 'Arrived' as const, fare: '1150.00', flagged: false, note: null },
    { driverName: 'Kassahun Ayele', phone: '+251912000008', nid: 'ET-NID-10008', lic: 'ET-LIC-10008', plate: 'AM-3-30982', cap: 44, route: 'aa_gd', station: 'aa_mercato', op: 'aa_mercato', hrs: 2, status: 'Delayed' as const, fare: '1550.00', flagged: false, note: 'Delayed 45m for tire inspection' },
    { driverName: 'Berhanu Desta', phone: '+251912000009', nid: 'ET-NID-10009', lic: 'ET-LIC-10009', plate: 'AA-3-88541', cap: 45, route: 'aa_mk', station: 'aa_meskel', op: 'aa_meskel_2', hrs: 14, status: 'Announced' as const, fare: '1650.00', flagged: false, note: null },
    { driverName: 'Hassen Ibrahim', phone: '+251912000010', nid: 'ET-NID-10010', lic: 'ET-LIC-10010', plate: 'SM-3-14023', cap: 40, route: 'aa_jj', station: 'aa_mercato', op: 'aa_mercato', hrs: -2, status: 'Cancelled' as const, fare: '1380.00', flagged: true, note: 'Cancelled due to weather advisory' },
    { driverName: 'Worku Abebe', phone: '+251912000011', nid: 'ET-NID-10011', lic: 'ET-LIC-10011', plate: 'AM-2-44108', cap: 24, route: 'bd_gd', station: 'bahir_dar', op: 'bahir_dar', hrs: 4, status: 'Approved' as const, fare: '390.00', flagged: false, note: null },
    { driverName: 'Girma Bekele', phone: '+251912000012', nid: 'ET-NID-10012', lic: 'ET-LIC-10012', plate: 'SD-3-55901', cap: 45, route: 'aa_hw', station: 'aa_meskel', op: 'aa_meskel_2', hrs: -18, status: 'Arrived' as const, fare: '650.00', flagged: false, note: null },
  ];

  const tripsByPlate: Record<string, { id: string; driverId: string; fare: string; operatorId: string }> = {};
  for (const item of fleet) {
    let driver = await db.orm.public.Driver.where({ licenseNo: item.lic }).first();
    if (!driver) {
      driver = await db.orm.public.Driver.create({
        name: item.driverName,
        phone: item.phone,
        passwordHash,
        nationalId: item.nid,
        licenseNo: item.lic,
        licenseExpiry: nextYear,
        registeredByOperatorId: ops[item.op]!.id,
        updatedAt: now,
      });
    }

    let vehicle = await db.orm.public.Vehicle.where({ plateNo: item.plate }).first();
    if (!vehicle) {
      vehicle = await db.orm.public.Vehicle.create({
        plateNo: item.plate,
        seatCapacity: item.cap,
        permitExpiry: nextYear,
        driverId: driver.id,
        updatedAt: now,
      });
    }

    let trip = await db.orm.public.Trip.where({
      routeId: routes[item.route]!.id,
      vehicleId: vehicle.id,
    }).first();
    if (!trip) {
      trip = await db.orm.public.Trip.create({
        routeId: routes[item.route]!.id,
        stationId: stations[item.station]!.id,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: new Date(now.getTime() + item.hrs * 60 * 60_000),
        actualDeparture:
          item.status === 'Departed' || item.status === 'Arrived'
            ? new Date(now.getTime() + (item.hrs + 0.25) * 60 * 60_000)
            : null,
        status: item.status,
        isFlagged: item.flagged,
        delayOrCancelNote: item.note,
        updatedAt: now,
      });
    }

    tripsByPlate[item.plate] = {
      id: trip.id,
      driverId: driver.id,
      fare: item.fare,
      operatorId: ops[item.op]!.id,
    };
  }

  // =========================================================================
  // 11. TripRequests (demand signals across corridors & channels)
  // =========================================================================
  const existingReqs = await db.orm.public.TripRequest.all();
  if (existingReqs.length < 18) {
    const channels = ['Mobile', 'USSD', 'Web', 'WalkIn'] as const;
    const routeKeys = Object.keys(routes);
    for (let i = existingReqs.length; i < 20; i += 1) {
      const p = passengers[i % passengers.length]!;
      const rKey = routeKeys[i % routeKeys.length]!;
      await db.orm.public.TripRequest.create({
        passengerId: p.id,
        routeId: routes[rKey]!.id,
        requestedDate: new Date(now.getTime() - (i % 12) * 60 * 60_000),
        seatsRequested: (i % 3) + 1,
        channel: channels[i % channels.length]!,
      });
    }
  }

  // =========================================================================
  // 12. Reservations & Payments across the last 12 hours (realistic gateway curves)
  // =========================================================================
  const plateList = Object.keys(tripsByPlate);
  for (let i = 1; i <= 48; i += 1) {
    const bookingCode = `SFR-COR-${String(2000 + i)}`;
    let reservation = await db.orm.public.Reservation.where({ bookingCode }).first();
    const plate = plateList[i % plateList.length]!;
    const tripInfo = tripsByPlate[plate]!;
    const passenger = passengers[i % passengers.length]!;

    // Spread evenly across last 12 hours so every hour bucket has real DB rows
    const hoursAgo = (i % 12) + 0.15;
    const createdAt = new Date(now.getTime() - hoursAgo * 60 * 60_000);

    const isWalkIn = i % 9 === 0;
    const isLocked = i % 13 === 0;
    const isCancelled = i % 11 === 0;
    const isExpired = i % 17 === 0;

    const channel = isWalkIn
      ? ('WalkIn' as const)
      : i % 4 === 0
      ? ('USSD' as const)
      : i % 3 === 0
      ? ('Web' as const)
      : ('Mobile' as const);

    const resStatus = isLocked
      ? ('Locked' as const)
      : isCancelled
      ? ('Cancelled' as const)
      : isExpired
      ? ('Expired' as const)
      : ('Confirmed' as const);

    if (!reservation) {
      reservation = await db.orm.public.Reservation.create({
        tripId: tripInfo.id,
        passengerId: isWalkIn ? null : passenger.id,
        walkInName: isWalkIn ? `Walk-in Passenger ${i}` : null,
        walkInPhone: isWalkIn ? `+25192200${String(i).padStart(4, '0')}` : null,
        seatNo: ((i - 1) % 14) + 1,
        bookingCode,
        channel,
        status: resStatus,
        lockedUntil: isLocked ? new Date(now.getTime() + 10 * 60_000) : null,
        createdAt,
        updatedAt: createdAt,
      });
    }

    if (!isExpired) {
      const existingPayment = await db.orm.public.Payment.where({
        reservationId: reservation.id,
      }).first();
      if (!existingPayment) {
        const method = isWalkIn ? ('OperatorCash' as const) : ('MobileMoney' as const);
        const providerPrefix = isWalkIn ? 'CASH' : i % 2 === 0 ? 'TEL' : 'CBE';
        const payStatus = isLocked
          ? ('Pending' as const)
          : isCancelled
          ? (i % 2 === 0 ? ('RefundPending' as const) : ('Refunded' as const))
          : ('Paid' as const);

        await db.orm.public.Payment.create({
          reservationId: reservation.id,
          amount: tripInfo.fare,
          method,
          status: payStatus,
          txRef: `${providerPrefix}-20261224-${2000 + i}`,
          collectedByOperatorId: method === 'OperatorCash' ? tripInfo.operatorId : null,
          createdAt,
          updatedAt: createdAt,
        });
      }
    }
  }

  // =========================================================================
  // 13. Approvals (6 realistic decisions: Approved + Rejected)
  // =========================================================================
  const approvalDefs = [
    { plate: 'OR-2-77412', code: 'APR-2026-0142', passed: true, decision: 'Approved' as const, reason: 'Permit & driver license verified' },
    { plate: 'AA-3-51209', code: 'APR-2026-0141', passed: true, decision: 'Approved' as const, reason: 'Cleared for scheduled Hawassa departure' },
    { plate: 'DD-2-20419', code: 'APR-2026-0143', passed: true, decision: 'Approved' as const, reason: 'Safety inspection passed' },
    { plate: 'AM-2-44108', code: 'APR-2026-0144', passed: true, decision: 'Approved' as const, reason: 'Regional corridor cleared' },
    { plate: 'SD-3-55901', code: 'APR-2026-0145', passed: true, decision: 'Approved' as const, reason: 'On-time departure approved' },
    { plate: 'SM-3-14023', code: 'APR-2026-0146', passed: false, decision: 'Rejected' as const, reason: 'Weather advisory hold on Jijiga corridor' },
  ];
  for (const ap of approvalDefs) {
    const existing = await db.orm.public.Approval.where({ approvalCode: ap.code }).first();
    if (!existing) {
      const tripInfo = tripsByPlate[ap.plate]!;
      await db.orm.public.Approval.create({
        tripId: tripInfo.id,
        operatorId: tripInfo.operatorId,
        approvalCode: ap.code,
        capabilityPassed: ap.passed,
        decision: ap.decision,
        reason: ap.reason,
        decidedAt: new Date(now.getTime() - 2 * 60 * 60_000),
      });
    }
  }

  // =========================================================================
  // 14. DriverSettlements (5 settlements for departed/arrived/approved trips)
  // =========================================================================
  const existingSettlements = await db.orm.public.DriverSettlement.all();
  if (existingSettlements.length < 5) {
    const settlementDefs = [
      { plate: 'AA-3-51209', amount: '2600.00', hrsAgo: 3 },
      { plate: 'DD-2-20419', amount: '4600.00', hrsAgo: 9 },
      { plate: 'SD-3-55901', amount: '3250.00', hrsAgo: 15 },
      { plate: 'OR-2-77412', amount: '880.00', hrsAgo: 1 },
      { plate: 'AM-2-44108', amount: '1170.00', hrsAgo: 2 },
    ];
    for (let i = existingSettlements.length; i < settlementDefs.length; i += 1) {
      const sd = settlementDefs[i]!;
      const info = tripsByPlate[sd.plate]!;
      await db.orm.public.DriverSettlement.create({
        tripId: info.id,
        driverId: info.driverId,
        operatorId: info.operatorId,
        amount: sd.amount,
        settledAt: new Date(now.getTime() - sd.hrsAgo * 60 * 60_000),
      });
    }
  }

  // =========================================================================
  // 15. Ensure AuditLog has real entries for EVERY SAFAR role/repo
  // =========================================================================
  const allAudits = await db.orm.public.AuditLog.all();
  const hasRole = (role: string) => allAudits.some((a) => a.actorRole.toUpperCase() === role);

  const roleAuditSeeds: Array<{
    entityType: string;
    entityId: string;
    action: string;
    oldValue: Record<string, unknown> | null;
    newValue: Record<string, unknown>;
    actorId: string;
    actorRole: string;
    channel: string;
    hrsAgo: number;
  }> = [];

  if (!hasRole('FEDERAL_MANAGER')) {
    roleAuditSeeds.push(
      {
        entityType: 'Route',
        entityId: routes.aa_hw!.id,
        action: 'UPDATE_OFFICIAL_FARE',
        oldValue: { officialFare: 620 },
        newValue: { officialFare: 650, corridor: 'Addis Ababa -> Hawassa' },
        actorId: primaryFed.id,
        actorRole: 'FEDERAL_MANAGER',
        channel: 'Web',
        hrsAgo: 9,
      },
      {
        entityType: 'Route',
        entityId: routes.aa_bd!.id,
        action: 'UPDATE_OFFICIAL_FARE',
        oldValue: { officialFare: 1150 },
        newValue: { officialFare: 1200, corridor: 'Addis Ababa -> Bahir Dar' },
        actorId: federalManagers[1]!.id,
        actorRole: 'FEDERAL_MANAGER',
        channel: 'Web',
        hrsAgo: 6,
      },
      {
        entityType: 'Route',
        entityId: routes.aa_mk!.id,
        action: 'ROUTE_CORRIDOR_VERIFIED',
        oldValue: null,
        newValue: { officialFare: 1650, distanceKm: 783, active: true },
        actorId: primaryFed.id,
        actorRole: 'FEDERAL_MANAGER',
        channel: 'Web',
        hrsAgo: 2,
      },
    );
  }

  if (!hasRole('REGIONAL_MANAGER')) {
    roleAuditSeeds.push(
      {
        entityType: 'StationManager',
        entityId: sms.adama!.id,
        action: 'STATION_MANAGER_PROVISIONED',
        oldValue: null,
        newValue: { station: 'Adama Bus Terminal', region: 'OR' },
        actorId: rms.OR!.id,
        actorRole: 'REGIONAL_MANAGER',
        channel: 'Web',
        hrsAgo: 10,
      },
      {
        entityType: 'Station',
        entityId: stations.bahir_dar!.id,
        action: 'REGIONAL_STATION_AUDITED',
        oldValue: { isActive: true },
        newValue: { isActive: true, region: 'AM', status: 'Operational' },
        actorId: rms.AM!.id,
        actorRole: 'REGIONAL_MANAGER',
        channel: 'Web',
        hrsAgo: 5,
      },
      {
        entityType: 'StationManager',
        entityId: sms.dire_dawa!.id,
        action: 'CORRIDOR_CAPACITY_REVIEWED',
        oldValue: null,
        newValue: { station: 'Dire Dawa Bus Terminal', region: 'DD' },
        actorId: rms.DD!.id,
        actorRole: 'REGIONAL_MANAGER',
        channel: 'Web',
        hrsAgo: 1.5,
      },
    );
  }

  if (!hasRole('STATION_MANAGER')) {
    roleAuditSeeds.push(
      {
        entityType: 'StationOperator',
        entityId: ops.aa_meskel_2!.id,
        action: 'OPERATOR_SHIFT_ASSIGNED',
        oldValue: null,
        newValue: { operator: 'Tigist Hailu', station: 'Meskel Square Bus Terminal' },
        actorId: sms.aa_meskel!.id,
        actorRole: 'STATION_MANAGER',
        channel: 'Web',
        hrsAgo: 8,
      },
      {
        entityType: 'Trip',
        entityId: tripsByPlate['AM-3-30982']!.id,
        action: 'TRIP_DELAY_RECORDED',
        oldValue: { status: 'Boarding' },
        newValue: { status: 'Delayed', note: 'Delayed 45m for tire inspection' },
        actorId: sms.aa_mercato!.id,
        actorRole: 'STATION_MANAGER',
        channel: 'Web',
        hrsAgo: 3,
      },
      {
        entityType: 'Trip',
        entityId: tripsByPlate['OR-3-19044']!.id,
        action: 'FLAGGED_DEPARTURE_REVIEWED',
        oldValue: { isFlagged: true },
        newValue: { isFlagged: true, reviewStatus: 'Pending Inspection' },
        actorId: sms.aa_meskel!.id,
        actorRole: 'STATION_MANAGER',
        channel: 'Web',
        hrsAgo: 1,
      },
    );
  }

  if (!hasRole('STATION_OPERATOR')) {
    roleAuditSeeds.push(
      {
        entityType: 'Approval',
        entityId: 'APR-2026-0142',
        action: 'APPROVE_DEPARTURE',
        oldValue: { status: 'Boarding' },
        newValue: { status: 'Approved', plateNo: 'OR-2-77412' },
        actorId: ops.aa_meskel!.id,
        actorRole: 'STATION_OPERATOR',
        channel: 'Web',
        hrsAgo: 4,
      },
      {
        entityType: 'Approval',
        entityId: 'APR-2026-0146',
        action: 'REJECT_DEPARTURE',
        oldValue: { status: 'Announced' },
        newValue: { status: 'Cancelled', reason: 'Weather advisory hold' },
        actorId: ops.aa_mercato!.id,
        actorRole: 'STATION_OPERATOR',
        channel: 'Web',
        hrsAgo: 2.5,
      },
      {
        entityType: 'DriverSettlement',
        entityId: tripsByPlate['AA-3-51209']!.id,
        action: 'DRIVER_SETTLEMENT_PAID',
        oldValue: null,
        newValue: { amount: 2600, currency: 'ETB', plateNo: 'AA-3-51209' },
        actorId: ops.aa_meskel!.id,
        actorRole: 'STATION_OPERATOR',
        channel: 'Web',
        hrsAgo: 1.2,
      },
      {
        entityType: 'Reservation',
        entityId: 'SFR-COR-2009',
        action: 'WALKIN_RESERVATION_CREATED',
        oldValue: null,
        newValue: { channel: 'WalkIn', method: 'OperatorCash' },
        actorId: ops.adama!.id,
        actorRole: 'STATION_OPERATOR',
        channel: 'WalkIn',
        hrsAgo: 0.7,
      },
    );
  }

  if (!hasRole('DRIVER')) {
    roleAuditSeeds.push(
      {
        entityType: 'Trip',
        entityId: tripsByPlate['AA-3-48210']!.id,
        action: 'TRIP_ANNOUNCED',
        oldValue: null,
        newValue: { plateNo: 'AA-3-48210', status: 'Boarding', corridor: 'AA -> Hawassa' },
        actorId: tripsByPlate['AA-3-48210']!.driverId,
        actorRole: 'DRIVER',
        channel: 'Mobile',
        hrsAgo: 7,
      },
      {
        entityType: 'Trip',
        entityId: tripsByPlate['AA-3-51209']!.id,
        action: 'TRIP_DEPARTED',
        oldValue: { status: 'Approved' },
        newValue: { status: 'Departed', plateNo: 'AA-3-51209' },
        actorId: tripsByPlate['AA-3-51209']!.driverId,
        actorRole: 'DRIVER',
        channel: 'Mobile',
        hrsAgo: 4,
      },
      {
        entityType: 'Trip',
        entityId: tripsByPlate['DD-2-20419']!.id,
        action: 'TRIP_ARRIVED',
        oldValue: { status: 'Departed' },
        newValue: { status: 'Arrived', plateNo: 'DD-2-20419' },
        actorId: tripsByPlate['DD-2-20419']!.driverId,
        actorRole: 'DRIVER',
        channel: 'Mobile',
        hrsAgo: 2,
      },
      {
        entityType: 'TripRequest',
        entityId: routes.aa_hw!.id,
        action: 'DEMAND_SPLIT_CHECKED',
        oldValue: null,
        newValue: { seatsDemand: 20, availableBuses: 2 },
        actorId: tripsByPlate['SD-3-55901']!.driverId,
        actorRole: 'DRIVER',
        channel: 'Mobile',
        hrsAgo: 0.5,
      },
    );
  }

  for (const a of roleAuditSeeds) {
    await db.orm.public.AuditLog.create({
      entityType: a.entityType,
      entityId: a.entityId,
      action: a.action,
      oldValue: a.oldValue as never,
      newValue: a.newValue as never,
      actorId: a.actorId,
      actorRole: a.actorRole,
      channel: a.channel,
      createdAt: new Date(now.getTime() - a.hrsAgo * 60 * 60_000),
    });
  }

  // =========================================================================
  // 16. Oromia Regional Manager Seed Data (from Safar_RegionalManager_Web mocks)
  // =========================================================================
  const orRegion = regions.OR!;
  const orStations = {
    adama: stations.adama!,
    jimma: stations.jimma!,
    shashemene: await findOrCreateStation('Shashemene', 'Shashemene', orRegion.id),
    ambo: await findOrCreateStation('Ambo', 'Ambo', orRegion.id),
  };

  // Station Managers for Shashemene and Ambo (Jimma intentionally left unassigned)
  const orSmSeeds = [
    { key: 'shashemene', name: 'Station manager B', email: 'shashemene.sm@safar.gov.et', phone: '+251912780022', station: orStations.shashemene.id, lang: 'AO' as const },
    { key: 'ambo', name: 'Station manager C', email: 'ambo.sm@safar.gov.et', phone: '+251913990033', station: orStations.ambo.id, lang: 'AM' as const },
  ];
  const orSms: Record<string, NonNullable<Awaited<ReturnType<typeof db.orm.public.StationManager.first>>>> = {};
  for (const s of orSmSeeds) {
    let existing = await db.orm.public.StationManager.where({ email: s.email }).first();
    if (!existing) {
      existing = await db.orm.public.StationManager.create({
        name: s.name,
        phone: s.phone,
        email: s.email,
        passwordHash,
        stationId: s.station,
        registeredByRegionalId: rms.OR!.id,
        preferredLang: s.lang,
        updatedAt: now,
      });
    }
    orSms[s.key] = existing;
  }

  // Operators for Shashemene and Ambo
  const orOpSeeds = [
    { key: 'sh_1', name: 'Bikila Gemechu', email: 'op1.shashemene@safar.gov.et', phone: '+251914100001', station: orStations.shashemene.id, sm: orSms.shashemene!.id, lang: 'AO' as const },
    { key: 'sh_2', name: 'Hawa Mohammed', email: 'op2.shashemene@safar.gov.et', phone: '+251914100002', station: orStations.shashemene.id, sm: orSms.shashemene!.id, lang: 'EN' as const },
    { key: 'am_1', name: 'Tola Daba', email: 'op1.ambo@safar.gov.et', phone: '+251914100003', station: orStations.ambo.id, sm: orSms.ambo!.id, lang: 'AM' as const },
    { key: 'am_2', name: 'Chaltu Bekele', email: 'op2.ambo@safar.gov.et', phone: '+251914100004', station: orStations.ambo.id, sm: orSms.ambo!.id, lang: 'AO' as const },
  ];
  const orOps: Record<string, NonNullable<Awaited<ReturnType<typeof db.orm.public.StationOperator.first>>>> = {};
  for (const o of orOpSeeds) {
    let existing = await db.orm.public.StationOperator.where({ email: o.email }).first();
    if (!existing) {
      existing = await db.orm.public.StationOperator.create({
        name: o.name,
        phone: o.phone,
        email: o.email,
        passwordHash,
        assignedStationId: o.station,
        registeredByManagerId: o.sm,
        preferredLang: o.lang,
        updatedAt: now,
      });
    }
    orOps[o.key] = existing;
  }

  // Oromia corridor routes
  const orRoutes = {
    ad_aa: routes.ad_aa!,
    aa_ad: routes.aa_ad!,
    aa_jm: routes.aa_jm!,
    jm_aa: await findOrCreateRoute(orStations.jimma.id, stations.aa_mercato!.id, '650.00', 352, primaryFed.id),
    ad_sh: await findOrCreateRoute(orStations.adama.id, orStations.shashemene.id, '300.00', 155, primaryFed.id),
    sh_ad: await findOrCreateRoute(orStations.shashemene.id, orStations.adama.id, '300.00', 155, primaryFed.id),
    sh_aa: await findOrCreateRoute(orStations.shashemene.id, stations.aa_meskel!.id, '300.00', 250, primaryFed.id),
    aa_am: await findOrCreateRoute(stations.aa_mercato!.id, orStations.ambo.id, '220.00', 114, primaryFed.id),
    am_aa: await findOrCreateRoute(orStations.ambo.id, stations.aa_mercato!.id, '220.00', 114, primaryFed.id),
  };

  // Oromia fleet & trips (including flagged departures at Ambo & corrected departure at Adama)
  const orFleet = [
    { driverName: 'Girma Tadesse', phone: '+251915000001', nid: 'ET-NID-20001', lic: 'ET-LIC-20001', plate: 'OR-3-00001', cap: 14, route: orRoutes.aa_ad, station: orStations.adama.id, op: ops.adama!.id, hrsAgo: 3, status: 'Departed' as const, fare: '250.00', flagged: false, note: null, booked: 14, refunded: 0 },
    { driverName: 'Abdisa Fekadu', phone: '+251915000004', nid: 'ET-NID-20004', lic: 'ET-LIC-20004', plate: 'OR-3-00004', cap: 14, route: orRoutes.ad_sh, station: orStations.adama.id, op: ops.adama!.id, hrsAgo: 72, status: 'Approved' as const, fare: '250.00', flagged: true, note: 'Manual gate slip APR-2026-0814 verified by Station manager A.', booked: 11, refunded: 1 },
    { driverName: 'Beshada Regassa', phone: '+251915000005', nid: 'ET-NID-20005', lic: 'ET-LIC-20005', plate: 'OR-3-00005', cap: 14, route: orRoutes.aa_ad, station: orStations.adama.id, op: ops.adama_2!.id, hrsAgo: 1, status: 'Delayed' as const, fare: '250.00', flagged: false, note: 'Delayed 20m at gate', booked: 9, refunded: 0 },
    { driverName: 'Kuma Lemma', phone: '+251915000112', nid: 'ET-NID-20112', lic: 'ET-LIC-20112', plate: 'OR-3-00112', cap: 14, route: orRoutes.sh_ad, station: orStations.shashemene.id, op: orOps.sh_1!.id, hrsAgo: 4, status: 'Departed' as const, fare: '300.00', flagged: false, note: null, booked: 14, refunded: 1 },
    { driverName: 'Mekonnen Dinka', phone: '+251915000118', nid: 'ET-NID-20118', lic: 'ET-LIC-20118', plate: 'OR-3-00118', cap: 14, route: orRoutes.sh_aa, station: orStations.shashemene.id, op: orOps.sh_2!.id, hrsAgo: -1, status: 'Approved' as const, fare: '300.00', flagged: false, note: null, booked: 12, refunded: 0 },
    { driverName: 'Nega Worku', phone: '+251915000201', nid: 'ET-NID-20201', lic: 'ET-LIC-20201', plate: 'OR-3-00201', cap: 14, route: orRoutes.jm_aa, station: orStations.jimma.id, op: ops.adama!.id, hrsAgo: 5, status: 'Departed' as const, fare: '650.00', flagged: false, note: null, booked: 13, refunded: 1 },
    { driverName: 'Teshome Abate', phone: '+251915000209', nid: 'ET-NID-20209', lic: 'ET-LIC-20209', plate: 'OR-3-00209', cap: 14, route: orRoutes.jm_aa, station: orStations.jimma.id, op: ops.adama!.id, hrsAgo: -2, status: 'Announced' as const, fare: '650.00', flagged: false, note: null, booked: 8, refunded: 0 },
    { driverName: 'Lema Gurmu', phone: '+251915000302', nid: 'ET-NID-20302', lic: 'ET-LIC-20302', plate: 'AA-3-00002', cap: 14, route: orRoutes.aa_am, station: orStations.ambo.id, op: orOps.am_1!.id, hrsAgo: 2, status: 'Departed' as const, fare: '220.00', flagged: true, note: null, booked: 10, refunded: 0 },
    { driverName: 'Dinsa Tulu', phone: '+251915000303', nid: 'ET-NID-20303', lic: 'ET-LIC-20303', plate: 'AA-3-00003', cap: 14, route: orRoutes.aa_am, station: orStations.ambo.id, op: orOps.am_1!.id, hrsAgo: 26, status: 'Departed' as const, fare: '220.00', flagged: true, note: null, booked: 9, refunded: 1 },
    { driverName: 'Fufa Hailu', phone: '+251915000304', nid: 'ET-NID-20304', lic: 'ET-LIC-20304', plate: 'OR-3-00304', cap: 14, route: orRoutes.am_aa, station: orStations.ambo.id, op: orOps.am_2!.id, hrsAgo: -0.5, status: 'Boarding' as const, fare: '220.00', flagged: false, note: null, booked: 7, refunded: 0 },
  ];

  const orTrips: Record<string, { id: string; driverId: string; opId: string; fare: string; stationId: string }> = {};
  for (const item of orFleet) {
    let driver = await db.orm.public.Driver.where({ licenseNo: item.lic }).first();
    if (!driver) {
      driver = await db.orm.public.Driver.create({
        name: item.driverName,
        phone: item.phone,
        passwordHash,
        nationalId: item.nid,
        licenseNo: item.lic,
        licenseExpiry: nextYear,
        registeredByOperatorId: item.op,
        updatedAt: now,
      });
    }

    let vehicle = await db.orm.public.Vehicle.where({ plateNo: item.plate }).first();
    if (!vehicle) {
      vehicle = await db.orm.public.Vehicle.create({
        plateNo: item.plate,
        seatCapacity: item.cap,
        permitExpiry: nextYear,
        driverId: driver.id,
        updatedAt: now,
      });
    }

    let trip = await db.orm.public.Trip.where({
      routeId: item.route.id,
      vehicleId: vehicle.id,
    }).first();
    const plannedAt = new Date(now.getTime() - item.hrsAgo * 60 * 60_000);
    if (!trip) {
      trip = await db.orm.public.Trip.create({
        routeId: item.route.id,
        stationId: item.station,
        driverId: driver.id,
        vehicleId: vehicle.id,
        plannedDeparture: plannedAt,
        actualDeparture: item.status === 'Departed' || item.status === 'Approved' ? plannedAt : null,
        status: item.status,
        isFlagged: item.flagged,
        delayOrCancelNote: item.note,
        updatedAt: now,
      });
    }

    orTrips[item.plate] = { id: trip.id, driverId: driver.id, opId: item.op, fare: item.fare, stationId: item.station };

    // Reservations & payments for realistic utilization and revenue
    for (let seat = 1; seat <= item.booked; seat += 1) {
      const code = `SFR-OR-${item.plate.replace(/[^A-Z0-9]/g, '')}-${seat}`;
      let res = await db.orm.public.Reservation.where({ bookingCode: code }).first();
      const isRefund = seat === item.booked && item.refunded > 0;
      if (!res) {
        res = await db.orm.public.Reservation.create({
          tripId: trip.id,
          passengerId: passengers[(seat + item.cap) % passengers.length]!.id,
          seatNo: seat,
          bookingCode: code,
          channel: seat % 3 === 0 ? 'USSD' : seat % 2 === 0 ? 'Web' : 'Mobile',
          status: isRefund ? 'Cancelled' : 'Confirmed',
          createdAt: plannedAt,
          updatedAt: plannedAt,
        });
      }
      const existingPay = await db.orm.public.Payment.where({ reservationId: res.id }).first();
      if (!existingPay) {
        await db.orm.public.Payment.create({
          reservationId: res.id,
          amount: item.fare,
          method: 'MobileMoney',
          status: isRefund ? 'Refunded' : 'Paid',
          txRef: `OR-${item.plate.replace(/[^A-Z0-9]/g, '')}-${seat}`,
          createdAt: plannedAt,
          updatedAt: plannedAt,
        });
      }
    }
  }

  // Corrected approval for OR-3-00004 (matches flg-3 in flags.mock.ts)
  const existingApr814 = await db.orm.public.Approval.where({ approvalCode: 'APR-2026-0814' }).first();
  if (!existingApr814 && orTrips['OR-3-00004']) {
    await db.orm.public.Approval.create({
      tripId: orTrips['OR-3-00004'].id,
      operatorId: orTrips['OR-3-00004'].opId,
      approvalCode: 'APR-2026-0814',
      capabilityPassed: true,
      decision: 'Approved',
      reason: 'Manual gate slip APR-2026-0814 verified by Station manager A.',
      decidedAt: new Date(now.getTime() - 71.5 * 60 * 60_000),
    });
  }

  // Ensure Oromia flag/correction audit logs exist (idempotent check)
  const latestAudits = await db.orm.public.AuditLog.all();
  const hasFlagAudit = latestAudits.some((a) => a.action === 'FLAGGED_UNAPPROVED' && a.entityId === orTrips['AA-3-00002']?.id);
  if (!hasFlagAudit && orTrips['AA-3-00002'] && orTrips['AA-3-00003'] && orTrips['OR-3-00004']) {
    const orAudits = [
      {
        entityType: 'Trip',
        entityId: orTrips['AA-3-00002'].id,
        action: 'FLAGGED_UNAPPROVED',
        oldValue: null,
        newValue: { summary: 'Flagged AA-3-00002 departing Ambo without approval', stationId: orStations.ambo.id },
        actorId: 'cron-worker',
        actorRole: 'REGIONAL_MANAGER',
        channel: 'Cron',
        createdAt: new Date(now.getTime() - 2 * 60 * 60_000),
      },
      {
        entityType: 'Trip',
        entityId: orTrips['AA-3-00003'].id,
        action: 'FLAGGED_UNAPPROVED',
        oldValue: null,
        newValue: { summary: 'Flagged AA-3-00003 departing Ambo without approval', stationId: orStations.ambo.id },
        actorId: 'cron-worker',
        actorRole: 'REGIONAL_MANAGER',
        channel: 'Cron',
        createdAt: new Date(now.getTime() - 26 * 60 * 60_000),
      },
      {
        entityType: 'Trip',
        entityId: orTrips['OR-3-00004'].id,
        action: 'FLAGGED_UNAPPROVED',
        oldValue: null,
        newValue: { summary: 'System flagged departure', stationId: orStations.adama.id },
        actorId: 'cron-worker',
        actorRole: 'REGIONAL_MANAGER',
        channel: 'Cron',
        createdAt: new Date(now.getTime() - 72 * 60 * 60_000),
      },
      {
        entityType: 'Trip',
        entityId: orTrips['OR-3-00004'].id,
        action: 'OVERSIGHT_ACTION',
        oldValue: { status: 'Flagged' },
        newValue: { summary: 'Manual gate slip APR-2026-0814 entered post-departure', stationId: orStations.adama.id },
        actorId: sms.adama!.id,
        actorRole: 'STATION_MANAGER',
        channel: 'Web',
        createdAt: new Date(now.getTime() - 71.5 * 60 * 60_000),
      },
      {
        entityType: 'StationManager',
        entityId: orSms.shashemene!.id,
        action: 'LOGIN_EVENT',
        oldValue: null,
        newValue: { summary: 'Authenticated into Shashemene Station', stationId: orStations.shashemene.id },
        actorId: orSms.shashemene!.id,
        actorRole: 'STATION_MANAGER',
        channel: 'Web',
        createdAt: new Date(now.getTime() - 96 * 60 * 60_000),
      },
    ];
    for (const a of orAudits) {
      await db.orm.public.AuditLog.create(a as never);
    }
  }

  console.log('Full SAFAR seed completed cleanly across all 18 PostgreSQL tables.');
  console.log('  Credentials (password for all seeded accounts: SafarPass123):');
  console.log('    Developer:        lemi.dev@safar.gov.et (alt: dev@safar.local)');
  console.log('    Federal Manager:  solomon.mol@safar.gov.et');
  console.log('    Regional Manager: chaltu.rm@safar.gov.et (OR), tewodros.rm@safar.gov.et (AM)');
  console.log('    Station Manager:  station.aa@safar.local');
  console.log('    Station Operator: operator.aa@safar.local');
  console.log('    Passenger:        +251911000001');
}

seed()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.close();
  });
