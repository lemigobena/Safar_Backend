import bcrypt from 'bcryptjs';
import { db } from '../config/db.js';
import { logAudit } from '../modules/audit/audit.service.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  getEthiopianDate,
  getEthiopianDayBounds,
} from '../utils/ethiopianTime.js';
import { splitFares } from '../utils/driverTax.js';
import { USUAL_SEAT_LAYOUTS } from '../utils/seatLayout.js';

const REGIONS = [
  { code: 'AA', name: 'Addis Ababa' },
  { code: 'AF', name: 'Afar' },
  { code: 'AM', name: 'Amhara' },
  { code: 'BG', name: 'Benishangul-Gumuz' },
  { code: 'CE', name: 'Central Ethiopia' },
  { code: 'DD', name: 'Dire Dawa' },
  { code: 'GA', name: 'Gambela' },
  { code: 'HR', name: 'Harari' },
  { code: 'OR', name: 'Oromia' },
  { code: 'SD', name: 'Sidama' },
  { code: 'SE', name: 'South Ethiopia' },
  { code: 'SM', name: 'Somali' },
  { code: 'SW', name: 'South West Ethiopia' },
  { code: 'TG', name: 'Tigray' },
] as const;

const PASSENGERS = [
  { name: 'Demo Passenger', phone: '+251911000001', lang: 'EN' as const },
  { name: 'Smoke Test Passenger', phone: '+251922640261', lang: 'EN' as const },
  { name: 'Flutter E2E Updated', phone: '+251998594208', lang: 'AM' as const },
  { name: 'Flutter E2E Two', phone: '+251995128413', lang: 'AO' as const },
  { name: 'Misganaw Habtamu', phone: '+251902393474', lang: 'EN' as const },
  { name: 'Abebe Kebede', phone: '+251911100002', lang: 'EN' as const },
  { name: 'Bontu Tadesse', phone: '+251911100003', lang: 'AO' as const },
  { name: 'Selamawit Desta', phone: '+251911100004', lang: 'AM' as const },
  { name: 'Yonas Mulugeta', phone: '+251911100005', lang: 'EN' as const },
  { name: 'Hanna Bekele', phone: '+251911100006', lang: 'AM' as const },
  { name: 'Gemechu Dinka', phone: '+251911100007', lang: 'AO' as const },
  { name: 'Meron Hailu', phone: '+251911100008', lang: 'EN' as const },
  { name: 'Fekadu Regassa', phone: '+251911100009', lang: 'AO' as const },
  { name: 'Rahel Getahun', phone: '+251911100010', lang: 'AM' as const },
  { name: 'Samuel Tesfaye', phone: '+251911100011', lang: 'EN' as const },
  { name: 'Amina Hassan', phone: '+251911100012', lang: 'EN' as const },
  { name: 'Zelalem Mengistu', phone: '+251911100013', lang: 'AM' as const },
  { name: 'Bethlehem Girma', phone: '+251911100014', lang: 'EN' as const },
  { name: 'Obsa Kebede', phone: '+251911100015', lang: 'AO' as const },
];

// Driver app demo: 14 passengers who paid digitally, in seat order. Seat 15 is a walk-in.
const FULL_MINIBUS_PASSENGERS = [
  { phone: '+251911100002', channel: 'Mobile' as const },
  { phone: '+251911100003', channel: 'Web' as const },
  { phone: '+251911100004', channel: 'Mobile' as const },
  { phone: '+251911100005', channel: 'USSD' as const },
  { phone: '+251911100006', channel: 'Mobile' as const },
  { phone: '+251911100007', channel: 'Web' as const },
  { phone: '+251911100008', channel: 'Mobile' as const },
  { phone: '+251911100009', channel: 'USSD' as const },
  { phone: '+251911100010', channel: 'Mobile' as const },
  { phone: '+251911100011', channel: 'Web' as const },
  { phone: '+251911100012', channel: 'Mobile' as const },
  { phone: '+251911100013', channel: 'USSD' as const },
  { phone: '+251911100014', channel: 'Mobile' as const },
  { phone: '+251911100015', channel: 'Web' as const },
];

async function run() {
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const devPassHash = await bcrypt.hash('SafarPass123', 10);
  const mgrPassHash = await bcrypt.hash('safar-manager-2026', 10);
  const opPassHash = await bcrypt.hash('safar-dispatch-2026', 10);
  const driverPinHash = await bcrypt.hash('123456', 10);

  // 1. Ensure all 14 official Ethiopian Regions exist
  const regionMap = new Map<string, string>();
  for (const r of REGIONS) {
    let row = await db.orm.public.Region.where({ code: r.code }).first();
    if (!row) {
      row = await db.orm.public.Region.create({
        code: r.code,
        name: r.name,
        updatedAt: now,
      });
    }
    regionMap.set(r.code, row.id);
  }

  // 2. Ensure Developer accounts exist
  let dev = await db.orm.public.Developer.where({ email: 'lemi.dev@safar.gov.et' }).first();
  if (!dev) {
    dev = await db.orm.public.Developer.create({
      name: 'Lemi Gobena',
      email: 'lemi.dev@safar.gov.et',
      phone: '+251900000001',
      passwordHash: devPassHash,
      preferredLang: 'EN',
      readOnlyAccess: false,
      updatedAt: now,
    });
  }
  const existingAdminDev = await db.orm.public.Developer.where({ email: 'dev@safar.local' }).first();
  if (!existingAdminDev) {
    await db.orm.public.Developer.create({
      name: 'Safar Dev Admin',
      email: 'dev@safar.local',
      phone: '+251900000099',
      passwordHash: devPassHash,
      preferredLang: 'EN',
      readOnlyAccess: true,
      updatedAt: now,
    });
  }

  // 3. Ensure Federal Manager exists
  let fed = await db.orm.public.FederalManager.where({ email: 'solomon.mol@safar.gov.et' }).first();
  if (!fed) {
    fed = await db.orm.public.FederalManager.create({
      name: 'Dr. Solomon Mengistu',
      email: 'solomon.mol@safar.gov.et',
      phone: '+251900000401',
      passwordHash: devPassHash,
      preferredLang: 'EN',
      registeredByDevId: dev.id,
      updatedAt: now,
    });
  }

  // 4. Ensure Regional Managers exist for the 6 newly added regions
  const extraRegionalManagers = [
    { code: 'AF', name: 'Ali Mohammed', email: 'ali.rm@safar.gov.et', phone: '+251911000506', lang: 'EN' as const },
    { code: 'BG', name: 'Basha Guma', email: 'basha.rm@safar.gov.et', phone: '+251911000507', lang: 'EN' as const },
    { code: 'CE', name: 'Tsegaye Bekele', email: 'tsegaye.rm@safar.gov.et', phone: '+251911000508', lang: 'AM' as const },
    { code: 'GA', name: 'Gatluak Nyoat', email: 'gatluak.rm@safar.gov.et', phone: '+251911000509', lang: 'EN' as const },
    { code: 'HR', name: 'Fatiya Abdullahi', email: 'fatiya.rm@safar.gov.et', phone: '+251911000510', lang: 'AO' as const },
    { code: 'SW', name: 'Alemayehu Shiferaw', email: 'alemayehu.rm@safar.gov.et', phone: '+251911000511', lang: 'AM' as const },
  ];
  for (const rm of extraRegionalManagers) {
    const exists = await db.orm.public.RegionalManager.where({ email: rm.email }).first();
    if (!exists) {
      await db.orm.public.RegionalManager.create({
        name: rm.name,
        email: rm.email,
        phone: rm.phone,
        passwordHash: devPassHash,
        preferredLang: rm.lang,
        regionId: regionMap.get(rm.code)!,
        registeredByFedId: fed.id,
        registeredByDevId: dev.id,
        updatedAt: now,
      });
    }
  }

  // Pick AA & OR regional managers for station managers
  const aaRegMgr =
    (await db.orm.public.RegionalManager.where({ regionId: regionMap.get('AA')! }).first()) ??
    (await db.orm.public.RegionalManager.first())!;
  const orRegMgr =
    (await db.orm.public.RegionalManager.where({ regionId: regionMap.get('OR')! }).first()) ??
    aaRegMgr;

  // 5. Ensure key Stations exist
  async function ensureStation(name: string, city: string, regionCode: string) {
    let st = await db.orm.public.Station.where({ name }).first();
    if (!st) {
      st = await db.orm.public.Station.create({
        name,
        city,
        regionId: regionMap.get(regionCode)!,
        isActive: true,
        updatedAt: now,
      });
    }
    return st;
  }

  const mercato = await ensureStation('Mercato Bus Terminal', 'Addis Ababa', 'AA');
  const hawassa = await ensureStation('Hawassa Central Terminal', 'Hawassa', 'SD');
  const adama = await ensureStation('Adama Bus Terminal', 'Adama', 'OR');
  const bahirDar = await ensureStation('Bahir Dar Regional Terminal', 'Bahir Dar', 'AM');
  const shashemene = await ensureStation('Shashemene Main Terminal', 'Shashemene', 'OR');

  // 6. Ensure Station Managers (from Bekalu's JSON)
  async function ensureStationManager(opts: {
    name: string;
    email: string;
    phone: string;
    stationId: string;
    regionalId: string;
  }) {
    let row = await db.orm.public.StationManager.where({ email: opts.email }).first();
    if (!row) {
      row = await db.orm.public.StationManager.create({
        name: opts.name,
        email: opts.email,
        phone: opts.phone,
        passwordHash: mgrPassHash,
        preferredLang: 'EN',
        isActive: true,
        stationId: opts.stationId,
        registeredByRegionalId: opts.regionalId,
        updatedAt: now,
      });
    }
    return row;
  }

  const mekdesSm = await ensureStationManager({
    name: 'Mekdes Hailu',
    email: 'mekdes.sm@safar.gov.et',
    phone: '+251911500100',
    stationId: mercato.id,
    regionalId: aaRegMgr.id,
  });
  const girmaSm = await ensureStationManager({
    name: 'Girma Tadesse',
    email: 'girma.sm@safar.gov.et',
    phone: '+251911500200',
    stationId: adama.id,
    regionalId: orRegMgr.id,
  });

  // 7. Ensure Station Operators (from Olit & Bekalu's JSON)
  async function ensureStationOperator(opts: {
    name: string;
    email: string;
    phone: string;
    stationId: string;
    managerId: string;
    isActive: boolean;
    suspendedReason?: string;
  }) {
    let row = await db.orm.public.StationOperator.where({ email: opts.email }).first();
    if (!row) {
      row = await db.orm.public.StationOperator.create({
        name: opts.name,
        email: opts.email,
        phone: opts.phone,
        passwordHash: opPassHash,
        preferredLang: 'EN',
        isActive: opts.isActive,
        suspendedReason: opts.suspendedReason ?? null,
        assignedStationId: opts.stationId,
        registeredByManagerId: opts.managerId,
        updatedAt: now,
      });
    }
    return row;
  }

  const abebeOp = await ensureStationOperator({
    name: 'Abebe Tadesse',
    email: 'abebe.op@safar.gov.et',
    phone: '+251911248092',
    stationId: mercato.id,
    managerId: mekdesSm.id,
    isActive: true,
  });
  await ensureStationOperator({
    name: 'Tigist Alemayehu',
    email: 'tigist.op@safar.gov.et',
    phone: '+251922334455',
    stationId: mercato.id,
    managerId: mekdesSm.id,
    isActive: true,
  });
  await ensureStationOperator({
    name: 'Dawit Teshome',
    email: 'dawit.op@safar.gov.et',
    phone: '+251933445566',
    stationId: mercato.id,
    managerId: mekdesSm.id,
    isActive: false,
    suspendedReason: 'Shift handover pending review',
  });
  const bontuOp = await ensureStationOperator({
    name: 'Bontu Kebede',
    email: 'bontu.op@safar.gov.et',
    phone: '+251944112233',
    stationId: adama.id,
    managerId: girmaSm.id,
    isActive: true,
  });

  // 8. Ensure Misganaw & Demo Passengers exist
  for (const p of PASSENGERS) {
    const exists = await db.orm.public.Passenger.where({ phone: p.phone }).first();
    if (!exists) {
      await db.orm.public.Passenger.create({
        name: p.name,
        phone: p.phone,
        passwordHash: devPassHash,
        preferredLang: p.lang,
        isActive: true,
        updatedAt: now,
      });
    }
  }

  // 9. Ensure Station-Manager Drivers & Vehicles (with capabilityStatus!)
  async function ensureDriver(opts: {
    name: string;
    phone: string;
    nationalId: string;
    licenseNo: string;
    licenseExpiry: Date;
    isActive: boolean;
    operatorId?: string;
  }) {
    let row = await db.orm.public.Driver.where({ phone: opts.phone }).first();
    if (!row) {
      const byNid = await db.orm.public.Driver.where({ nationalId: opts.nationalId }).first();
      if (byNid) return byNid;
      row = await db.orm.public.Driver.create({
        name: opts.name,
        phone: opts.phone,
        nationalId: opts.nationalId,
        licenseNo: opts.licenseNo,
        licenseExpiry: opts.licenseExpiry,
        passwordHash: driverPinHash,
        preferredLang: 'EN',
        isActive: opts.isActive,
        registeredByOperatorId: opts.operatorId ?? abebeOp.id,
        updatedAt: now,
      });
    }
    return row;
  }

  const dawitDrv = await ensureDriver({
    name: 'Dawit Kebede',
    phone: '+251911234567',
    nationalId: 'FAN-89241033',
    licenseNo: 'ET-DL-492018',
    licenseExpiry: new Date('2027-08-30T00:00:00.000Z'),
    isActive: true,
  });
  const solomonDrv = await ensureDriver({
    name: 'Solomon Bekele',
    phone: '+251922987654',
    nationalId: 'FAN-44109821',
    licenseNo: 'ET-DL-381920',
    licenseExpiry: new Date('2027-06-15T00:00:00.000Z'),
    isActive: true,
  });
  const yohannesDrv = await ensureDriver({
    name: 'Yohannes Girma',
    phone: '+251933456789',
    nationalId: 'FAN-31894012',
    licenseNo: 'ET-DL-204911',
    licenseExpiry: new Date('2026-12-01T00:00:00.000Z'),
    isActive: true,
  });
  const bekeleDrv = await ensureDriver({
    name: 'Bekele Tulu',
    phone: '+251911882210',
    nationalId: 'FAN-1029384',
    licenseNo: 'ET-DL-119842',
    licenseExpiry: new Date('2027-02-10T00:00:00.000Z'),
    isActive: false,
    operatorId: bontuOp.id,
  });

  async function ensureVehicle(opts: {
    plateNo: string;
    seatCapacity: number;
    permitExpiry: Date;
    driverId: string;
    capabilityStatus: 'passed' | 'pending' | 'suspended';
    suspensionReason: string | null;
    lastInspectionAt: Date;
  }) {
    let row = await db.orm.public.Vehicle.where({ plateNo: opts.plateNo }).first();
    if (!row) {
      row = await db.orm.public.Vehicle.create({
        plateNo: opts.plateNo,
        seatCapacity: opts.seatCapacity,
        permitExpiry: opts.permitExpiry,
        driverId: opts.driverId,
        capabilityStatus: opts.capabilityStatus,
        suspensionReason: opts.suspensionReason,
        lastInspectionAt: opts.lastInspectionAt,
        updatedAt: now,
      });
    } else {
      await db.orm.public.Vehicle.where({ id: row.id }).update({
        capabilityStatus: opts.capabilityStatus,
        suspensionReason: opts.suspensionReason,
        lastInspectionAt: opts.lastInspectionAt,
        updatedAt: now,
      });
    }
    return row;
  }

  const v1 = await ensureVehicle({
    plateNo: 'AA-3-48210',
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: dawitDrv.id,
    capabilityStatus: 'passed',
    suspensionReason: null,
    lastInspectionAt: new Date('2026-12-18T10:00:00.000Z'),
  });
  await ensureVehicle({
    plateNo: 'OR-3-19044',
    seatCapacity: 45,
    permitExpiry: nextYear,
    driverId: solomonDrv.id,
    capabilityStatus: 'passed',
    suspensionReason: null,
    lastInspectionAt: new Date('2026-12-19T10:00:00.000Z'),
  });
  await ensureVehicle({
    plateNo: 'OR-2-77412',
    seatCapacity: 15,
    permitExpiry: nextYear,
    driverId: dawitDrv.id,
    capabilityStatus: 'passed',
    suspensionReason: null,
    lastInspectionAt: new Date('2026-12-20T10:00:00.000Z'),
  });
  await ensureVehicle({
    plateNo: 'AA-3-71904',
    seatCapacity: 45,
    permitExpiry: new Date('2027-05-20T00:00:00.000Z'),
    driverId: solomonDrv.id,
    capabilityStatus: 'pending',
    suspensionReason: null,
    lastInspectionAt: new Date('2026-11-30T10:00:00.000Z'),
  });
  const vSuspended = await ensureVehicle({
    plateNo: 'OR-3-77218',
    seatCapacity: 45,
    permitExpiry: new Date('2027-01-12T00:00:00.000Z'),
    driverId: yohannesDrv.id,
    capabilityStatus: 'suspended',
    suspensionReason: 'Rear tire wear — replacement required',
    lastInspectionAt: new Date('2026-12-10T10:00:00.000Z'),
  });
  const vAdama = await ensureVehicle({
    plateNo: 'OR-3-99001',
    seatCapacity: 15,
    permitExpiry: new Date('2027-02-28T00:00:00.000Z'),
    driverId: bekeleDrv.id,
    capabilityStatus: 'passed',
    suspensionReason: null,
    lastInspectionAt: new Date('2026-12-20T10:00:00.000Z'),
  });

  const fedId = fed.id;

  // 10. Ensure key Routes + populate stops (0–8) on all routes
  async function ensureRoute(originId: string, destId: string, fare: string, distKm: number, stops: number) {
    let row = await db.orm.public.Route.where({
      originStationId: originId,
      destinationStationId: destId,
    }).first();
    if (!row) {
      row = await db.orm.public.Route.create({
        originStationId: originId,
        destinationStationId: destId,
        officialFare: fare,
        distanceKm: distKm,
        stops,
        isActive: true,
        updatedByFederalId: fedId,
        updatedAt: now,
      });
    } else if (row.stops === 0) {
      await db.orm.public.Route.where({ id: row.id }).update({
        stops,
        updatedAt: now,
      });
    }
    return row;
  }

  const rAdamaShashemene = await ensureRoute(adama.id, shashemene.id, '320', 155, 3);

  // Driver app corridors: both directions, so a driver can also plan the return trip
  const rMercatoHawassa = await ensureRoute(mercato.id, hawassa.id, '650', 275, 4);
  const rHawassaMercato = await ensureRoute(hawassa.id, mercato.id, '650', 275, 4);
  const rMercatoAdama = await ensureRoute(mercato.id, adama.id, '220', 99, 2);
  const rAdamaMercato = await ensureRoute(adama.id, mercato.id, '220', 99, 2);
  const rMercatoBahirDar = await ensureRoute(mercato.id, bahirDar.id, '980', 560, 6);
  const rBahirDarMercato = await ensureRoute(bahirDar.id, mercato.id, '980', 560, 6);

  // Drivers and vehicles registered before these fields existed get them once; later
  // changes made by a Station Operator are kept.
  const driverRoutes: Array<[string, string]> = [
    ['+251911234567', rMercatoHawassa.id],
    ['+251922987654', rMercatoBahirDar.id],
    ['+251933456789', rMercatoHawassa.id],
    ['+251911882210', rAdamaShashemene.id],
    ['+251911482910', rMercatoHawassa.id],
  ];
  const assignMissingRoutes = async () => {
    for (const [phone, routeId] of driverRoutes) {
      const driver = await db.orm.public.Driver.where({ phone }).first();
      if (driver && !driver.assignedRouteId) {
        await db.orm.public.Driver.where({ id: driver.id }).update({
          assignedRouteId: routeId,
          updatedAt: now,
        });
      }
    }
  };
  const describeVehicles = async () => {
    for (const vehicle of await db.orm.public.Vehicle.all()) {
      if (vehicle.vehicleType) continue;
      const type =
        vehicle.seatCapacity === 15 ? 'MinibusHighRoof' : vehicle.seatCapacity > 30 ? 'Bus' : null;
      if (!type) continue;
      await db.orm.public.Vehicle.where({ id: vehicle.id }).update({
        vehicleType: type,
        seatLayout: vehicle.seatLayout ?? USUAL_SEAT_LAYOUTS[type] ?? null,
        updatedAt: now,
      });
    }
  };

  // Mercato is the only Addis Ababa station for now. Databases seeded earlier may still have
  // Meskel Square: hide it and its routes, but keep the rows because old trips use them.
  const oldMeskel = await db.orm.public.Station.where({ name: 'Meskel Square Bus Terminal' }).first();
  if (oldMeskel) {
    await db.orm.public.Station.where({ id: oldMeskel.id }).update({ isActive: false, updatedAt: now });
    for (const rt of await db.orm.public.Route.where({ isActive: true }).all()) {
      if (rt.originStationId === oldMeskel.id || rt.destinationStationId === oldMeskel.id) {
        await db.orm.public.Route.where({ id: rt.id }).update({ isActive: false, updatedAt: now });
      }
    }
  }

  // Backfill stops on remaining routes
  const allRoutes = await db.orm.public.Route.all();
  for (const rt of allRoutes) {
    if (rt.stops === 0) {
      const estStops = Math.max(1, Math.min(8, Math.round((rt.distanceKm ?? 150) / 90)));
      await db.orm.public.Route.where({ id: rt.id }).update({ stops: estStops, updatedAt: now });
    }
  }

  // 11. Backfill Trip.boardingAt & arrivedAt for trips with Approval rows
  const approvals = await db.orm.public.Approval.all();
  for (const ap of approvals) {
    const trip = await db.orm.public.Trip.where({ id: ap.tripId }).first();
    if (!trip) continue;
    if (!trip.boardingAt) {
      const boardingAt = new Date(ap.decidedAt.getTime() - 25 * 60_000);
      const arrivedAt =
        trip.status === 'Arrived' ? new Date(trip.plannedDeparture.getTime() + 4 * 60 * 60_000) : null;
      await db.orm.public.Trip.where({ id: trip.id }).update({
        boardingAt,
        arrivedAt,
        updatedAt: now,
      });
    }
  }

  // 12. Ensure Flagged Trips + TripFlag entries exist
  const existingFlags = await db.orm.public.TripFlag.all();
  if (existingFlags.length === 0) {
    const flaggedExpiredTrip = await db.orm.public.Trip.create({
      routeId: rMercatoHawassa.id,
      stationId: mercato.id,
      driverId: yohannesDrv.id,
      vehicleId: vSuspended.id,
      plannedDeparture: new Date(now.getTime() - 3 * 60 * 60_000),
      boardingAt: new Date(now.getTime() - 3.5 * 60 * 60_000),
      status: 'Rejected',
      isFlagged: true,
      delayOrCancelNote: 'Driver license expired on Dec 01, 2026 — Departure blocked',
      updatedAt: now,
    });
    await db.orm.public.TripFlag.create({
      tripId: flaggedExpiredTrip.id,
      flagType: 'MissingData',
      status: 'open',
      reasonCode: 'operator_missed',
      correctionNote: 'Awaiting renewed PSV license verification.',
      updatedAt: now,
    });

    const unapprovedTrip = await db.orm.public.Trip.create({
      routeId: rAdamaShashemene.id,
      stationId: adama.id,
      driverId: bekeleDrv.id,
      vehicleId: vAdama.id,
      plannedDeparture: new Date(now.getTime() - 5 * 60 * 60_000),
      boardingAt: new Date(now.getTime() - 5.4 * 60 * 60_000),
      actualDeparture: new Date(now.getTime() - 4.9 * 60 * 60_000),
      status: 'Departed',
      isFlagged: true,
      delayOrCancelNote: 'Departed without operator APR slip',
      updatedAt: now,
    });
    await db.orm.public.TripFlag.create({
      tripId: unapprovedTrip.id,
      flagType: 'UnapprovedDeparture',
      status: 'open',
      reasonCode: 'unauthorized',
      updatedAt: now,
    });

    const resolvedFlagTrip = await db.orm.public.Trip.create({
      routeId: rMercatoHawassa.id,
      stationId: mercato.id,
      driverId: dawitDrv.id,
      vehicleId: v1.id,
      plannedDeparture: new Date(now.getTime() - 24 * 60 * 60_000),
      boardingAt: new Date(now.getTime() - 24.5 * 60 * 60_000),
      actualDeparture: new Date(now.getTime() - 23.9 * 60 * 60_000),
      arrivedAt: new Date(now.getTime() - 19 * 60 * 60_000),
      status: 'Arrived',
      isFlagged: false,
      delayOrCancelNote: 'Sync delay resolved after manual APR verification',
      updatedAt: now,
    });
    await db.orm.public.TripFlag.create({
      tripId: resolvedFlagTrip.id,
      flagType: 'UnapprovedDeparture',
      status: 'resolved',
      reasonCode: 'sync_delay',
      correctionNote: 'Offline network sync delayed operator approval upload.',
      reviewNote: 'Verified paper APR slip matched station register.',
      reviewedById: mekdesSm.id,
      reviewedByRole: 'STATION_MANAGER',
      reviewedAt: new Date(now.getTime() - 22 * 60 * 60_000),
      updatedAt: now,
    });
  }

  // 13. Driver app demo: Fita's account, a full minibus tomorrow, and waiting passengers
  const fitaDrv = await ensureDriver({
    name: 'Fita Alemayehu',
    phone: '+251911482910',
    nationalId: 'NID-8842-1903',
    licenseNo: 'PSV-ETH-A-49201',
    licenseExpiry: nextYear,
    isActive: true,
  });
  const fitaMinibus = await ensureVehicle({
    plateNo: 'ET-3-B4821',
    seatCapacity: 15,
    permitExpiry: nextYear,
    driverId: fitaDrv.id,
    capabilityStatus: 'passed',
    suspensionReason: null,
    lastInspectionAt: now,
  });

  await assignMissingRoutes();
  await describeVehicles();

  const today = getEthiopianDate(now);
  const tomorrow = addDaysToEthiopianDate(today, 1);
  const fullDeparture = ethiopianDateHourToInstant(tomorrow, 8);
  const fullToken = tomorrow.slice(2).replaceAll('-', '');
  const fitaTrips = await db.orm.public.Trip.where({ driverId: fitaDrv.id }).all();
  const minibusBusy = fitaTrips.some(
    (t) =>
      !['Cancelled', 'Rejected'].includes(t.status) &&
      Math.abs(t.plannedDeparture.getTime() - fullDeparture.getTime()) < 12 * 60 * 60_000,
  );
  const seatedPassengers = await Promise.all(
    FULL_MINIBUS_PASSENGERS.map(async (p) => {
      const row = await db.orm.public.Passenger.where({ phone: p.phone }).first();
      if (!row) throw new Error(`Seed passenger ${p.phone} is missing`);
      return { id: row.id, channel: p.channel };
    }),
  );

  if (!minibusBusy) {
    // One transaction, so an interrupted run never leaves a half-filled minibus
    await db.transaction(async (tx) => {
      const trip = await tx.orm.public.Trip.create({
        routeId: rMercatoHawassa.id,
        stationId: mercato.id,
        driverId: fitaDrv.id,
        vehicleId: fitaMinibus.id,
        plannedDeparture: fullDeparture,
        status: 'Approved',
        isFlagged: false,
        updatedAt: now,
      });
      await tx.orm.public.Approval.create({
        tripId: trip.id,
        operatorId: abebeOp.id,
        approvalCode: `APR-FULL-${fullToken}`,
        capabilityPassed: true,
        decision: 'Approved',
        decidedAt: now,
      });
      for (const [index, passenger] of seatedPassengers.entries()) {
        const seat = String(index + 1).padStart(2, '0');
        const reservation = await tx.orm.public.Reservation.create({
          tripId: trip.id,
          passengerId: passenger.id,
          seatNo: index + 1,
          bookingCode: `FULL-${fullToken}-${seat}`,
          channel: passenger.channel,
          status: 'Confirmed',
          updatedAt: now,
        });
        await tx.orm.public.Payment.create({
          reservationId: reservation.id,
          amount: '650.00',
          method: 'MobileMoney',
          status: 'Paid',
          txRef: `FULL-TX-${fullToken}-${seat}`,
          updatedAt: now,
        });
      }
      const walkIn = await tx.orm.public.Reservation.create({
        tripId: trip.id,
        walkInName: 'Sara Negash',
        seatNo: 15,
        bookingCode: `FULL-${fullToken}-15`,
        channel: 'WalkIn',
        status: 'Confirmed',
        updatedAt: now,
      });
      await tx.orm.public.Payment.create({
        reservationId: walkIn.id,
        amount: '650.00',
        method: 'OperatorCash',
        status: 'Paid',
        collectedByOperatorId: abebeOp.id,
        updatedAt: now,
      });
      await tx.orm.public.DriverSettlement.create({
        tripId: trip.id,
        driverId: fitaDrv.id,
        operatorId: abebeOp.id,
        amount: (splitFares(975000).driverCents / 100).toFixed(2),
        settledAt: now,
      });
    });
  }

  // Waiting passengers per day; a route that already has requests that day is left alone
  const waiting = [
    { route: rMercatoHawassa, date: today, hour: 15, seats: 7 },
    { route: rMercatoHawassa, date: today, hour: 17, seats: 11 },
    { route: rHawassaMercato, date: today, hour: 16, seats: 9 },
    { route: rMercatoAdama, date: today, hour: 15, seats: 6 },
    { route: rAdamaMercato, date: today, hour: 17, seats: 4 },
    { route: rMercatoBahirDar, date: today, hour: 16, seats: 5 },
    { route: rMercatoHawassa, date: tomorrow, hour: 8, seats: 14 },
    { route: rHawassaMercato, date: tomorrow, hour: 14, seats: 12 },
    { route: rMercatoAdama, date: tomorrow, hour: 9, seats: 8 },
    { route: rAdamaMercato, date: tomorrow, hour: 16, seats: 7 },
    { route: rBahirDarMercato, date: tomorrow, hour: 7, seats: 6 },
  ];
  const requestsBefore = await db.orm.public.TripRequest.all();
  for (const [index, w] of waiting.entries()) {
    const day = getEthiopianDayBounds(w.date);
    const alreadyWaiting = requestsBefore.some(
      (r) => r.routeId === w.route.id && r.requestedDate >= day.start && r.requestedDate < day.end,
    );
    const passenger = seatedPassengers[index % seatedPassengers.length];
    if (alreadyWaiting || !passenger) continue;
    await db.orm.public.TripRequest.create({
      passengerId: passenger.id,
      routeId: w.route.id,
      requestedDate: ethiopianDateHourToInstant(w.date, w.hour),
      seatsRequested: w.seats,
      channel: 'Mobile',
    });
  }

  // 14. Two weeks of trips, so the station, regional and federal screens have figures to show.
  // Each day is added once; its first booking code tells whether it is already there.
  const v2 = (await db.orm.public.Vehicle.where({ plateNo: 'AA-3-71904' }).first())!;
  const dailyTrips = [
    { route: rMercatoHawassa, driver: dawitDrv, vehicle: v1, operator: abebeOp, hour: 7, fare: 650, seats: 14 },
    { route: rMercatoBahirDar, driver: solomonDrv, vehicle: v2, operator: abebeOp, hour: 9, fare: 980, seats: 12 },
    { route: rAdamaMercato, driver: bekeleDrv, vehicle: vAdama, operator: bontuOp, hour: 11, fare: 220, seats: 9 },
    { route: rHawassaMercato, driver: dawitDrv, vehicle: v1, operator: abebeOp, hour: 15, fare: 650, seats: 10 },
    { route: rMercatoAdama, driver: fitaDrv, vehicle: fitaMinibus, operator: abebeOp, hour: 18, fare: 220, seats: 8 },
  ];
  for (let ago = 13; ago >= 0; ago -= 1) {
    const date = addDaysToEthiopianDate(today, -ago);
    const token = date.slice(2).replaceAll('-', '');
    if (await db.orm.public.Reservation.where({ bookingCode: `DAY-${token}-0-01` }).first()) continue;
    await db.transaction(async (tx) => {
      for (const [index, plan] of dailyTrips.entries()) {
        const plannedDeparture = ethiopianDateHourToInstant(date, plan.hour);
        const hasLeft = plannedDeparture <= now;
        const trip = await tx.orm.public.Trip.create({
          routeId: plan.route.id,
          stationId: plan.route.originStationId,
          driverId: plan.driver.id,
          vehicleId: plan.vehicle.id,
          plannedDeparture,
          status: hasLeft ? 'Approved' : 'Announced',
          updatedAt: now,
        });
        if (hasLeft) {
          await tx.orm.public.Approval.create({
            tripId: trip.id,
            operatorId: plan.operator.id,
            approvalCode: `APR-DAY-${token}-${index}`,
            capabilityPassed: true,
            decision: 'Approved',
            decidedAt: new Date(plannedDeparture.getTime() - 20 * 60_000),
          });
        }
        const seats = plan.seats - ((ago + index) % 4);
        for (let seat = 1; seat <= seats; seat += 1) {
          const walkIn = seat % 4 === 0;
          const passenger = seatedPassengers[seat % seatedPassengers.length]!;
          const reservation = await tx.orm.public.Reservation.create({
            tripId: trip.id,
            ...(walkIn ? { walkInName: 'Walk-in passenger' } : { passengerId: passenger.id }),
            seatNo: seat,
            bookingCode: `DAY-${token}-${index}-${String(seat).padStart(2, '0')}`,
            channel: walkIn ? 'WalkIn' : passenger.channel,
            status: 'Confirmed',
            updatedAt: now,
          });
          await tx.orm.public.Payment.create({
            reservationId: reservation.id,
            amount: plan.fare.toFixed(2),
            method: walkIn ? 'OperatorCash' : 'MobileMoney',
            status: 'Paid',
            collectedByOperatorId: walkIn ? plan.operator.id : null,
            updatedAt: now,
          });
        }
      }
    });
  }

  // 15. Demand, delays and cancellations for the same days (not today, which operators still work on).
  const pastDemand = [
    { route: rMercatoBahirDar, hour: 8, seats: 16 },
    { route: rMercatoHawassa, hour: 9, seats: 7 },
    { route: rAdamaMercato, hour: 17, seats: 5 },
    { route: rBahirDarMercato, hour: 7, seats: 11 },
  ];
  for (let ago = 13; ago >= 1; ago -= 1) {
    const date = addDaysToEthiopianDate(today, -ago);
    const token = date.slice(2).replaceAll('-', '');
    const delayedBooking = await db.orm.public.Reservation.where({ bookingCode: `DAY-${token}-${ago % 5}-01` }).first();
    const alreadyAdded = await db.orm.public.TripRequest.where({ routeId: rMercatoBahirDar.id })
      .where((r) => r.requestedDate.eq(ethiopianDateHourToInstant(date, pastDemand[0]!.hour)))
      .first();
    if (!delayedBooking || alreadyAdded) continue;
    await db.transaction(async (tx) => {
      for (const [index, wanted] of pastDemand.entries()) {
        await tx.orm.public.TripRequest.create({
          passengerId: seatedPassengers[(ago + index) % seatedPassengers.length]!.id,
          routeId: wanted.route.id,
          requestedDate: ethiopianDateHourToInstant(date, wanted.hour),
          seatsRequested: wanted.seats - ((ago + index) % 3),
          channel: index % 2 === 0 ? 'Mobile' : 'USSD',
        });
      }
      if (ago % 2 === 0) {
        await logAudit(
          {
            entityType: 'Trip',
            entityId: delayedBooking.tripId,
            action: 'TRIP_DELAY_REPORTED',
            newValue: { delayMinutes: 25 },
            actorId: dawitDrv.id,
            actorRole: 'DRIVER',
            channel: 'Mobile',
          },
          tx,
        );
      }
      if (ago % 3 === 0) {
        const plan = dailyTrips[ago % dailyTrips.length]!;
        await tx.orm.public.Trip.create({
          routeId: plan.route.id,
          stationId: plan.route.originStationId,
          driverId: plan.driver.id,
          vehicleId: plan.vehicle.id,
          plannedDeparture: ethiopianDateHourToInstant(date, 20),
          status: 'Cancelled',
          delayOrCancelNote: 'Vehicle breakdown',
          updatedAt: now,
        });
      }
    });
  }

  // 16. Print final counts
  const counts = {
    regions: (await db.orm.public.Region.all()).length,
    stations: (await db.orm.public.Station.all()).length,
    routes: (await db.orm.public.Route.all()).length,
    developers: (await db.orm.public.Developer.all()).length,
    federalManagers: (await db.orm.public.FederalManager.all()).length,
    regionalManagers: (await db.orm.public.RegionalManager.all()).length,
    stationManagers: (await db.orm.public.StationManager.all()).length,
    stationOperators: (await db.orm.public.StationOperator.all()).length,
    drivers: (await db.orm.public.Driver.all()).length,
    vehicles: (await db.orm.public.Vehicle.all()).length,
    passengers: (await db.orm.public.Passenger.all()).length,
    trips: (await db.orm.public.Trip.all()).length,
    tripFlags: (await db.orm.public.TripFlag.all()).length,
    tripRequests: (await db.orm.public.TripRequest.all()).length,
    reservations: (await db.orm.public.Reservation.all()).length,
    payments: (await db.orm.public.Payment.all()).length,
    approvals: (await db.orm.public.Approval.all()).length,
    settlements: (await db.orm.public.DriverSettlement.all()).length,
    auditLogs: (await db.orm.public.AuditLog.all()).length,
  };
  console.log('Unified seed completed cleanly:');
  console.table(counts);
}

run()
  .catch((err) => {
    console.error('Unified seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.close();
  });
