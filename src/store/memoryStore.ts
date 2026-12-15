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

export interface StationOperatorEntity {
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
  registeredByOperatorId: string;
  createdAt: string;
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
  oldValue: unknown;
  newValue: unknown;
  actorId: string;
  actorRole: string;
  channel: string;
  createdAt: string;
}

export interface SafarMemoryStore {
  operators: StationOperatorEntity[];
  drivers: DriverEntity[];
  trips: TripEntity[];
  reservations: ReservationEntity[];
  payments: PaymentEntity[];
  approvals: ApprovalEntity[];
  settlements: SettlementEntity[];
  auditLogs: AuditLogEntity[];
  approvalSeq: number;
  ticketSeq: number;
  settlementSeq: number;
}

const DEFAULT_OP_PASSWORD_HASH = bcrypt.hashSync('safar-dispatch-2026', 8);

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
        stationName: 'Mercato Station',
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
        registeredByOperatorId: 'op-mercato-01',
        createdAt: '2026-12-04T11:00:00.000Z',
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
    ],
    reservations: [],
    payments: [],
    approvals: [],
    settlements: [],
    auditLogs: [],
    approvalSeq: 420,
    ticketSeq: 8841,
    settlementSeq: 92,
  };
}

export const store: SafarMemoryStore = createSeedStore();

export function appendAuditLog(entry: Omit<AuditLogEntity, 'id' | 'createdAt'>): AuditLogEntity {
  const record: AuditLogEntity = {
    id: randomUUID(),
    ...entry,
    createdAt: new Date().toISOString(),
  };
  store.auditLogs.push(record);
  return record;
}

export function resetStoreForTests(): void {
  const fresh = createSeedStore();
  store.operators = fresh.operators;
  store.drivers = fresh.drivers;
  store.trips = fresh.trips;
  store.reservations = fresh.reservations;
  store.payments = fresh.payments;
  store.approvals = fresh.approvals;
  store.settlements = fresh.settlements;
  store.auditLogs = fresh.auditLogs;
  store.approvalSeq = fresh.approvalSeq;
  store.ticketSeq = fresh.ticketSeq;
  store.settlementSeq = fresh.settlementSeq;
}
