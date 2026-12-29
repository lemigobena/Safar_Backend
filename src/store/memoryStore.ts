import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';

export type TripStatus =
  | 'Announced'
  | 'Boarding'
  | 'Approved'
  | 'Departed'
  | 'Arrived'
  | 'Delayed'
  | 'Rejected'
  | 'Cancelled';

export type BookingChannel = 'Web' | 'Mobile' | 'USSD' | 'WalkIn';
export type ReservationStatus = 'Locked' | 'Confirmed' | 'Cancelled' | 'Expired';
export type PaymentMethod = 'MobileMoney' | 'OperatorCash';
export type PaymentStatus = 'Paid' | 'Pending' | 'RefundPending' | 'Refunded';
export type ApprovalDecision = 'Approved' | 'Rejected';
export type CapabilityStatus = 'passed' | 'pending' | 'suspended';
export type FlagResolution = 'open' | 'resolved' | 'escalated';
export type CorrectionReasonCode =
  | 'sync_delay'
  | 'emergency'
  | 'operator_missed'
  | 'unauthorized'
  | 'other';

export interface StationOperatorEntity {
  id: string;
  name: string;
  phone: string;
  email: string;
  passwordHash: string;
  assignedStationId: string;
  stationName: string;
  preferredLanguage?: 'EN' | 'AM' | 'AO';
  isActive: boolean;
  isDeleted?: boolean;
  suspendedReason?: string;
}

export interface StationManagerEntity {
  id: string;
  name: string;
  phone: string;
  email: string;
  passwordHash: string;
  assignedStationId: string;
  stationName: string;
}

export interface DriverEntity {
  id: string;
  name: string;
  phone: string;
  nationalId: string;
  licenseNo: string;
  licenseExpiry: string;
  routePermitExpiry: string;
  plateNo: string;
  seatCapacity: number;
  status: 'Active' | 'License Expired' | 'Suspended';
  suspendedReason?: string;
  pinHash?: string;
  stationId?: string;
  registeredByOperatorId: string;
  createdAt: string;
}

export interface VehicleEntity {
  id: string;
  stationId: string;
  plateNo: string;
  model: string;
  capacity: number;
  driverId: string;
  driverName: string;
  capabilityStatus: CapabilityStatus;
  lastInspection: string;
  notes?: string;
}

export interface TripEntity {
  id: string;
  routeId: string;
  route: string;
  origin: string;
  destination: string;
  bay: string;
  stationId: string;
  driverId: string;
  driverName: string;
  driverNid: string;
  plateNo: string;
  licenseNo: string;
  licenseExpiry: string;
  licenseValid: boolean;
  plannedDeparture: string;
  capacity: number;
  bookedSeats: number;
  appBookings: number;
  walkInBookings: number;
  fareEtb: number;
  status: TripStatus;
  isFlagged: boolean;
  flagResolution?: FlagResolution;
  correctionId?: string;
  approvalCode?: string;
  holdCode?: string;
  rejectionReason?: string;
  settlementStatus: 'Settled' | 'Pending';
  settlementVoucher?: string;
  settledAt?: string;
  settledBy?: string;
}

export interface ReservationEntity {
  id: string;
  tripId: string;
  seatNo: number;
  seatLabel: string;
  walkInName: string;
  walkInPhone: string;
  bookingCode: string;
  channel: BookingChannel;
  status: ReservationStatus;
  lockedUntil: string | null;
  createdAt: string;
}

export interface PaymentEntity {
  id: string;
  reservationId: string;
  amount: number;
  method: PaymentMethod;
  status: PaymentStatus;
  txRef: string;
  collectedByOperatorId: string;
  createdAt: string;
}

export interface ApprovalEntity {
  id: string;
  tripId: string;
  operatorId: string;
  approvalCode: string;
  capabilityPassed: boolean;
  decision: ApprovalDecision;
  reason?: string;
  decidedAt: string;
}

export interface FlagCorrectionEntity {
  id: string;
  tripId: string;
  stationId: string;
  outcome: 'resolved' | 'escalated';
  reasonCode: CorrectionReasonCode;
  note: string;
  reviewedBy: string;
  reviewedByName: string;
  reviewedAt: string;
}

export interface DailyStationReportEntity {
  stationId: string;
  date: string;
  departures: number;
  seatsSold: number;
  capacity: number;
  revenueEtb: number;
  flagged: number;
  onTimeRatePct: number;
}

export interface SettlementEntity {
  id: string;
  voucherNo: string;
  tripId: string;
  driverId: string;
  operatorId: string;
  grossAmount: number;
  commissionAmount: number;
  gateLevyAmount: number;
  netAmount: number;
  method: string;
  settledAt: string;
}

export interface AuditLogEntity {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  stationId?: string;
  oldValue: unknown;
  newValue: unknown;
  actorId: string;
  actorRole: string;
  channel: string;
  createdAt: string;
}

export interface RouteTariffEntity {
  id: string;
  stationId: string;
  origin: string;
  destination: string;
  routeName: string;
  stops: number;
  officialFareEtb: number;
  isActive: boolean;
  lastUpdatedAt: string;
  updatedByName: string;
}

export interface SafarMemoryStore {
  operators: StationOperatorEntity[];
  stationManagers: StationManagerEntity[];
  drivers: DriverEntity[];
  vehicles: VehicleEntity[];
  tariffs: RouteTariffEntity[];
  trips: TripEntity[];
  reservations: ReservationEntity[];
  payments: PaymentEntity[];
  approvals: ApprovalEntity[];
  flagCorrections: FlagCorrectionEntity[];
  dailyReports: DailyStationReportEntity[];
  settlements: SettlementEntity[];
  auditLogs: AuditLogEntity[];
  approvalSeq: number;
  ticketSeq: number;
  settlementSeq: number;
}

const DEFAULT_OP_PASSWORD_HASH = bcrypt.hashSync('safar-dispatch-2026', 8);
const DEFAULT_SM_PASSWORD_HASH = bcrypt.hashSync('safar-manager-2026', 8);

export function createSeedStore(): SafarMemoryStore {
  return {
    operators: [
      {
        id: 'op-mercato-01',
        name: 'Abebe Tadesse',
        phone: '+251911248092',
        email: 'abebe.op@safar.gov.et',
        passwordHash: DEFAULT_OP_PASSWORD_HASH,
        assignedStationId: 'stn-mercato-01',
        stationName: 'Addis Ababa — Mercato Terminal',
        isActive: true,
      },
      {
        id: 'op-mercato-02',
        name: 'Tigist Alemayehu',
        phone: '+251922334455',
        email: 'tigist.op@safar.gov.et',
        passwordHash: DEFAULT_OP_PASSWORD_HASH,
        assignedStationId: 'stn-mercato-01',
        stationName: 'Addis Ababa — Mercato Terminal',
        isActive: true,
      },
      {
        id: 'op-mercato-03',
        name: 'Dawit Teshome',
        phone: '+251933445566',
        email: 'dawit.op@safar.gov.et',
        passwordHash: DEFAULT_OP_PASSWORD_HASH,
        assignedStationId: 'stn-mercato-01',
        stationName: 'Addis Ababa — Mercato Terminal',
        isActive: false,
        suspendedReason: 'Shift handover pending review',
      },
      {
        id: 'op-adama-01',
        name: 'Bontu Kebede',
        phone: '+251944112233',
        email: 'bontu.op@safar.gov.et',
        passwordHash: DEFAULT_OP_PASSWORD_HASH,
        assignedStationId: 'stn-adama-01',
        stationName: 'Adama Main Terminal',
        isActive: true,
      },
    ],
    stationManagers: [
      {
        id: 'sm-mercato-01',
        name: 'Mekdes Hailu',
        phone: '+251911500100',
        email: 'mekdes.sm@safar.gov.et',
        passwordHash: DEFAULT_SM_PASSWORD_HASH,
        assignedStationId: 'stn-mercato-01',
        stationName: 'Addis Ababa — Mercato Terminal',
      },
      {
        id: 'sm-adama-01',
        name: 'Girma Tadesse',
        phone: '+251911500200',
        email: 'girma.sm@safar.gov.et',
        passwordHash: DEFAULT_SM_PASSWORD_HASH,
        assignedStationId: 'stn-adama-01',
        stationName: 'Adama Main Terminal',
      },
    ],
    drivers: [
      {
        id: 'drv-1',
        name: 'Dawit Kebede',
        phone: '+251911234567',
        nationalId: 'FAN-89241033',
        licenseNo: 'ET-DL-492018',
        licenseExpiry: '2027-08-30',
        routePermitExpiry: '2027-04-15',
        plateNo: 'AA-3-48210',
        seatCapacity: 45,
        status: 'Active',
        stationId: 'stn-mercato-01',
        registeredByOperatorId: 'op-mercato-01',
        createdAt: '2026-12-01T08:00:00.000Z',
      },
      {
        id: 'drv-2',
        name: 'Solomon Bekele',
        phone: '+251922987654',
        nationalId: 'FAN-44109821',
        licenseNo: 'ET-DL-381920',
        licenseExpiry: '2027-06-15',
        routePermitExpiry: '2027-05-20',
        plateNo: 'AA-3-71904',
        seatCapacity: 45,
        status: 'Active',
        stationId: 'stn-mercato-01',
        registeredByOperatorId: 'op-mercato-01',
        createdAt: '2026-12-02T09:15:00.000Z',
      },
      {
        id: 'drv-3',
        name: 'Yohannes Girma',
        phone: '+251933456789',
        nationalId: 'FAN-31894012',
        licenseNo: 'ET-DL-204911',
        licenseExpiry: '2026-12-01',
        routePermitExpiry: '2027-01-12',
        plateNo: 'OR-3-77218',
        seatCapacity: 45,
        status: 'License Expired',
        stationId: 'stn-mercato-01',
        registeredByOperatorId: 'op-mercato-01',
        createdAt: '2026-12-03T10:30:00.000Z',
      },
      {
        id: 'drv-4',
        name: 'Bekele Tulu',
        phone: '+251911882210',
        nationalId: 'FAN-1029384',
        licenseNo: 'ET-DL-119842',
        licenseExpiry: '2027-02-10',
        routePermitExpiry: '2027-02-28',
        plateNo: 'OR-3-29011',
        seatCapacity: 32,
        status: 'Suspended',
        suspendedReason: 'Pending license verification',
        stationId: 'stn-adama-01',
        registeredByOperatorId: 'op-mercato-01',
        createdAt: '2026-12-04T11:00:00.000Z',
      },
    ],
    vehicles: [
      {
        id: 'veh-1',
        stationId: 'stn-mercato-01',
        plateNo: 'AA-3-48210',
        model: 'Yutong Intercity Coach',
        capacity: 45,
        driverId: 'drv-1',
        driverName: 'Dawit Kebede',
        capabilityStatus: 'passed',
        lastInspection: '2026-12-18',
      },
      {
        id: 'veh-2',
        stationId: 'stn-mercato-01',
        plateNo: 'AA-3-71904',
        model: 'Isuzu NPR Bus',
        capacity: 45,
        driverId: 'drv-2',
        driverName: 'Solomon Bekele',
        capabilityStatus: 'pending',
        lastInspection: '2026-11-30',
        notes: 'Scheduled for annual brake check',
      },
      {
        id: 'veh-3',
        stationId: 'stn-mercato-01',
        plateNo: 'OR-3-77218',
        model: 'Higer Touring Coach',
        capacity: 45,
        driverId: 'drv-3',
        driverName: 'Yohannes Girma',
        capabilityStatus: 'suspended',
        lastInspection: '2026-12-10',
        notes: 'Rear tire wear — replacement required',
      },
      {
        id: 'veh-adama-1',
        stationId: 'stn-adama-01',
        plateNo: 'OR-3-99001',
        model: 'Toyota Hiace (Minibus)',
        capacity: 15,
        driverId: 'drv-4',
        driverName: 'Bekele Tulu',
        capabilityStatus: 'passed',
        lastInspection: '2026-12-20',
      },
    ],
    tariffs: [
      {
        id: 'rte-add-hwa',
        stationId: 'stn-mercato-01',
        origin: 'Addis Ababa',
        destination: 'Hawassa',
        routeName: 'Addis–Hawassa',
        stops: 3,
        officialFareEtb: 650,
        isActive: true,
        lastUpdatedAt: '2026-12-20T08:00:00.000Z',
        updatedByName: 'Mekdes Hailu',
      },
      {
        id: 'rte-add-bjr',
        stationId: 'stn-mercato-01',
        origin: 'Addis Ababa',
        destination: 'Bahir Dar',
        routeName: 'Addis–Bahir Dar',
        stops: 5,
        officialFareEtb: 950,
        isActive: true,
        lastUpdatedAt: '2026-12-18T10:30:00.000Z',
        updatedByName: 'Mekdes Hailu',
      },
      {
        id: 'rte-add-ada',
        stationId: 'stn-mercato-01',
        origin: 'Addis Ababa',
        destination: 'Adama',
        routeName: 'Addis–Adama',
        stops: 1,
        officialFareEtb: 400,
        isActive: true,
        lastUpdatedAt: '2026-12-22T09:15:00.000Z',
        updatedByName: 'Mekdes Hailu',
      },
      {
        id: 'rte-ada-shs',
        stationId: 'stn-adama-01',
        origin: 'Adama',
        destination: 'Shashemene',
        routeName: 'Adama–Shashemene',
        stops: 2,
        officialFareEtb: 320,
        isActive: true,
        lastUpdatedAt: '2026-12-21T07:45:00.000Z',
        updatedByName: 'Girma Tadesse',
      },
    ],
    trips: [
      {
        id: 'TRP-2026-081',
        routeId: 'rte-add-hwa',
        route: 'Addis–Hawassa',
        origin: 'Addis Ababa',
        destination: 'Hawassa',
        bay: 'Bay 04',
        stationId: 'stn-mercato-01',
        driverId: 'drv-1',
        driverName: 'Dawit Kebede',
        driverNid: 'FAN-89241033',
        plateNo: 'AA-3-48210',
        licenseNo: 'ET-DL-492018',
        licenseExpiry: 'Aug 2027',
        licenseValid: true,
        plannedDeparture: '14:30',
        capacity: 45,
        bookedSeats: 38,
        appBookings: 26,
        walkInBookings: 12,
        fareEtb: 650,
        status: 'Boarding',
        isFlagged: false,
        approvalCode: 'APR-2026-0419',
        settlementStatus: 'Settled',
        settlementVoucher: 'STL-2026-0089',
        settledAt: '14:22 EAT',
        settledBy: 'Abebe T.',
      },
      {
        id: 'TRP-2026-082',
        routeId: 'rte-add-bjr',
        route: 'Addis–Bahir Dar',
        origin: 'Addis Ababa',
        destination: 'Bahir Dar',
        bay: 'Bay 02',
        stationId: 'stn-mercato-01',
        driverId: 'drv-2',
        driverName: 'Solomon Bekele',
        driverNid: 'FAN-44109821',
        plateNo: 'AA-3-71904',
        licenseNo: 'ET-DL-381920',
        licenseExpiry: 'Jun 2027',
        licenseValid: true,
        plannedDeparture: '15:00',
        capacity: 45,
        bookedSeats: 41,
        appBookings: 29,
        walkInBookings: 12,
        fareEtb: 950,
        status: 'Approved',
        isFlagged: false,
        approvalCode: 'APR-2026-0418',
        settlementStatus: 'Pending',
        settlementVoucher: 'STL-2026-0090',
      },
      {
        id: 'TRP-2026-083',
        routeId: 'rte-add-ada',
        route: 'Addis–Adama',
        origin: 'Addis Ababa',
        destination: 'Adama',
        bay: 'Bay 07',
        stationId: 'stn-mercato-01',
        driverId: 'drv-3',
        driverName: 'Samuel Tadesse',
        driverNid: 'FAN-62051944',
        plateNo: 'OR-3-19452',
        licenseNo: 'ET-DL-512004',
        licenseExpiry: 'Aug 2027',
        licenseValid: true,
        plannedDeparture: '15:15',
        capacity: 45,
        bookedSeats: 22,
        appBookings: 14,
        walkInBookings: 8,
        fareEtb: 400,
        status: 'Announced',
        isFlagged: false,
        settlementStatus: 'Pending',
        settlementVoucher: 'STL-2026-0091',
      },
      {
        id: 'TRP-2026-084',
        routeId: 'rte-add-hwa',
        route: 'Addis–Hawassa',
        origin: 'Addis Ababa',
        destination: 'Hawassa',
        bay: 'Bay 05',
        stationId: 'stn-mercato-01',
        driverId: 'drv-3',
        driverName: 'Yohannes Girma',
        driverNid: 'FAN-31894012',
        plateNo: 'AA-3-55018',
        licenseNo: 'ET-DL-204911',
        licenseExpiry: '2026-12-01',
        licenseValid: false,
        plannedDeparture: '15:45',
        capacity: 45,
        bookedSeats: 14,
        appBookings: 10,
        walkInBookings: 4,
        fareEtb: 650,
        status: 'Rejected',
        isFlagged: true,
        flagResolution: 'open',
        holdCode: 'HOLD-0417',
        rejectionReason: 'Driver license expired on Dec 01, 2026 — Departure blocked',
        settlementStatus: 'Pending',
      },
      {
        id: 'TRP-2026-085',
        routeId: 'rte-add-ada',
        route: 'Addis–Adama',
        origin: 'Addis Ababa',
        destination: 'Adama',
        bay: 'Bay 08',
        stationId: 'stn-mercato-01',
        driverId: 'drv-4',
        driverName: 'Tadesse Lemma',
        driverNid: 'FAN-77410295',
        plateNo: 'OR-3-80231',
        licenseNo: 'ET-DL-662019',
        licenseExpiry: 'Mar 2027',
        licenseValid: true,
        plannedDeparture: '13:30',
        capacity: 45,
        bookedSeats: 45,
        appBookings: 30,
        walkInBookings: 15,
        fareEtb: 400,
        status: 'Departed',
        isFlagged: false,
        approvalCode: 'APR-2026-0412',
        settlementStatus: 'Settled',
        settlementVoucher: 'STL-2026-0088',
        settledAt: '13:18 EAT',
        settledBy: 'Abebe T.',
      },
      {
        id: 'TRP-2026-901',
        routeId: 'rte-ada-shs',
        route: 'Adama–Shashemene',
        origin: 'Adama',
        destination: 'Shashemene',
        bay: 'Bay 01',
        stationId: 'stn-adama-01',
        driverId: 'drv-4',
        driverName: 'Bekele Tulu',
        driverNid: 'FAN-1029384',
        plateNo: 'OR-3-99001',
        licenseNo: 'ET-DL-119842',
        licenseExpiry: 'Feb 2027',
        licenseValid: true,
        plannedDeparture: '09:15',
        capacity: 15,
        bookedSeats: 12,
        appBookings: 8,
        walkInBookings: 4,
        fareEtb: 320,
        status: 'Departed',
        isFlagged: true,
        flagResolution: 'open',
        rejectionReason: 'Departed without operator APR slip',
        settlementStatus: 'Pending',
      },
    ],
    reservations: [],
    payments: [],
    approvals: [],
    flagCorrections: [],
    dailyReports: [
      { stationId: 'stn-mercato-01', date: '2026-12-26', departures: 24, seatsSold: 412, capacity: 460, revenueEtb: 184500, flagged: 1, onTimeRatePct: 91 },
      { stationId: 'stn-mercato-01', date: '2026-12-25', departures: 22, seatsSold: 380, capacity: 430, revenueEtb: 169200, flagged: 0, onTimeRatePct: 94 },
      { stationId: 'stn-mercato-01', date: '2026-12-24', departures: 26, seatsSold: 455, capacity: 495, revenueEtb: 204800, flagged: 1, onTimeRatePct: 88 },
      { stationId: 'stn-mercato-01', date: '2026-12-23', departures: 23, seatsSold: 392, capacity: 445, revenueEtb: 175600, flagged: 0, onTimeRatePct: 92 },
      { stationId: 'stn-mercato-01', date: '2026-12-22', departures: 21, seatsSold: 356, capacity: 410, revenueEtb: 158900, flagged: 0, onTimeRatePct: 95 },
      { stationId: 'stn-mercato-01', date: '2026-12-21', departures: 25, seatsSold: 428, capacity: 475, revenueEtb: 191300, flagged: 2, onTimeRatePct: 86 },
      { stationId: 'stn-mercato-01', date: '2026-12-20', departures: 24, seatsSold: 405, capacity: 455, revenueEtb: 181100, flagged: 0, onTimeRatePct: 93 },
      { stationId: 'stn-mercato-01', date: '2026-12-19', departures: 20, seatsSold: 334, capacity: 395, revenueEtb: 149400, flagged: 1, onTimeRatePct: 90 },
      { stationId: 'stn-mercato-01', date: '2026-12-18', departures: 22, seatsSold: 368, capacity: 425, revenueEtb: 164700, flagged: 0, onTimeRatePct: 92 },
      { stationId: 'stn-mercato-01', date: '2026-12-17', departures: 23, seatsSold: 389, capacity: 440, revenueEtb: 173200, flagged: 0, onTimeRatePct: 91 },
      { stationId: 'stn-mercato-01', date: '2026-12-16', departures: 19, seatsSold: 318, capacity: 375, revenueEtb: 142500, flagged: 1, onTimeRatePct: 89 },
      { stationId: 'stn-mercato-01', date: '2026-12-15', departures: 21, seatsSold: 349, capacity: 405, revenueEtb: 155800, flagged: 0, onTimeRatePct: 94 },
      { stationId: 'stn-mercato-01', date: '2026-12-14', departures: 25, seatsSold: 432, capacity: 480, revenueEtb: 193600, flagged: 0, onTimeRatePct: 93 },
      { stationId: 'stn-mercato-01', date: '2026-12-13', departures: 22, seatsSold: 371, capacity: 425, revenueEtb: 166300, flagged: 1, onTimeRatePct: 88 },
      { stationId: 'stn-adama-01', date: '2026-12-26', departures: 14, seatsSold: 210, capacity: 250, revenueEtb: 92400, flagged: 1, onTimeRatePct: 89 },
      { stationId: 'stn-adama-01', date: '2026-12-25', departures: 12, seatsSold: 190, capacity: 225, revenueEtb: 84200, flagged: 0, onTimeRatePct: 92 },
    ],
    settlements: [],
    auditLogs: [],
    approvalSeq: 420,
    ticketSeq: 8841,
    settlementSeq: 92,
  };
}

export const store: SafarMemoryStore = createSeedStore();

export function appendAuditLog(entry: Omit<AuditLogEntity, 'id' | 'createdAt'>): AuditLogEntity {
  const record: AuditLogEntity = Object.freeze({
    id: randomUUID(),
    ...entry,
    createdAt: new Date().toISOString(),
  });
  store.auditLogs.push(record);
  return record;
}

export function resetStoreForTests(): void {
  const fresh = createSeedStore();
  store.operators = fresh.operators;
  store.stationManagers = fresh.stationManagers;
  store.drivers = fresh.drivers;
  store.vehicles = fresh.vehicles;
  store.tariffs = fresh.tariffs;
  store.trips = fresh.trips;
  store.reservations = fresh.reservations;
  store.payments = fresh.payments;
  store.approvals = fresh.approvals;
  store.flagCorrections = fresh.flagCorrections;
  store.dailyReports = fresh.dailyReports;
  store.settlements = fresh.settlements;
  store.auditLogs = fresh.auditLogs;
  store.approvalSeq = fresh.approvalSeq;
  store.ticketSeq = fresh.ticketSeq;
  store.settlementSeq = fresh.settlementSeq;
}
