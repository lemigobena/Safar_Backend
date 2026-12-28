import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { createApp } from '../../src/app.js';
import { db } from '../../src/config/db.js';
import { signAccessToken } from '../../src/utils/jwt.js';

let server: http.Server;
let baseUrl = '';

async function deleteAll(): Promise<void> {
  for (const row of await db.orm.public.AuditLog.all()) {
    await db.orm.public.AuditLog.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Payment.all()) {
    await db.orm.public.Payment.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Reservation.all()) {
    await db.orm.public.Reservation.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.DriverSettlement.all()) {
    await db.orm.public.DriverSettlement.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Approval.all()) {
    await db.orm.public.Approval.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.TripRequest.all()) {
    await db.orm.public.TripRequest.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Trip.all()) {
    await db.orm.public.Trip.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Vehicle.all()) {
    await db.orm.public.Vehicle.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Driver.all()) {
    await db.orm.public.Driver.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.StationOperator.all()) {
    await db.orm.public.StationOperator.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.StationManager.all()) {
    await db.orm.public.StationManager.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.RegionalManager.all()) {
    await db.orm.public.RegionalManager.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Route.all()) {
    await db.orm.public.Route.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.FederalManager.all()) {
    await db.orm.public.FederalManager.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Station.all()) {
    await db.orm.public.Station.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Region.all()) {
    await db.orm.public.Region.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Passenger.all()) {
    await db.orm.public.Passenger.where({ id: row.id }).delete();
  }
  for (const row of await db.orm.public.Developer.all()) {
    await db.orm.public.Developer.where({ id: row.id }).delete();
  }
}

async function seedFixture() {
  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60_000);
  const dummyHash = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

  const region = await db.orm.public.Region.create({
    name: 'TestRegion-Addis',
    code: 'TR-AA',
    updatedAt: now,
  });
  const originStation = await db.orm.public.Station.create({
    name: 'Mercato Terminal',
    city: 'Addis Ababa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const destStation = await db.orm.public.Station.create({
    name: 'Hawassa Terminal',
    city: 'Hawassa',
    regionId: region.id,
    isActive: true,
    updatedAt: now,
  });
  const route = await db.orm.public.Route.create({
    originStationId: originStation.id,
    destinationStationId: destStation.id,
    officialFare: '650.00',
    distanceKm: 275,
    isActive: true,
    updatedAt: now,
  });

  const dev = await db.orm.public.Developer.create({
    name: 'Dev User',
    phone: '+251911000101',
    email: 'dev@safar.test',
    passwordHash: dummyHash,
    updatedAt: now,
  });
  const fedMgr = await db.orm.public.FederalManager.create({
    name: 'Fed Mgr',
    phone: '+251911000102',
    email: 'fed@safar.test',
    passwordHash: dummyHash,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const regMgr = await db.orm.public.RegionalManager.create({
    name: 'Reg Mgr',
    phone: '+251911000103',
    email: 'reg@safar.test',
    passwordHash: dummyHash,
    regionId: region.id,
    registeredByFedId: fedMgr.id,
    registeredByDevId: dev.id,
    updatedAt: now,
  });
  const stnMgr = await db.orm.public.StationManager.create({
    name: 'Stn Mgr',
    phone: '+251911000104',
    email: 'stn@safar.test',
    passwordHash: dummyHash,
    stationId: originStation.id,
    registeredByRegionalId: regMgr.id,
    updatedAt: now,
  });
  const operator = await db.orm.public.StationOperator.create({
    name: 'Olit Operator',
    phone: '+251911000105',
    email: 'op@safar.test',
    passwordHash: dummyHash,
    assignedStationId: originStation.id,
    registeredByManagerId: stnMgr.id,
    updatedAt: now,
  });
  const driver = await db.orm.public.Driver.create({
    name: 'Fita Driver',
    phone: '+251911482910',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    nationalId: 'NID-TEST-001',
    licenseNo: 'LIC-TEST-001',
    licenseExpiry: nextYear,
    registeredByOperatorId: operator.id,
    updatedAt: now,
  });
  const vehicle = await db.orm.public.Vehicle.create({
    plateNo: 'ET-3-T1001',
    seatCapacity: 44,
    permitExpiry: nextYear,
    driverId: driver.id,
    updatedAt: now,
  });
  const passenger = await db.orm.public.Passenger.create({
    name: 'Abebe Passenger',
    phone: '+251911223344',
    passwordHash: dummyHash,
    preferredLang: 'EN',
    updatedAt: now,
  });

  const token = signAccessToken({
    sub: driver.id,
    role: 'DRIVER',
    phone: driver.phone,
    preferredLang: driver.preferredLang,
    name: driver.name,
  });

  return {
    route,
    originStation,
    destStation,
    operator,
    driver,
    vehicle,
    passenger,
    token,
  };
}

async function getJson<T>(path: string, token: string): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe('Driver settlement figures', () => {
  before(async () => {
    server = http.createServer(createApp());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    await deleteAll();
  });

  beforeEach(async () => {
    await deleteAll();
  });

  after(async () => {
    await deleteAll();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await db.close();
  });

  it('counts only Confirmed+Paid at payment amount, excludes RefundPending/Refunded from paid and unpaid, and classifies cash strictly by payment method', async () => {
    const fx = await seedFixture();
    const now = new Date();

    const trip = await db.orm.public.Trip.create({
      routeId: fx.route.id,
      stationId: fx.originStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(now.getTime() + 60 * 60_000),
      status: 'Approved',
      isFlagged: false,
      updatedAt: now,
    });

    // 1. Confirmed with NO payment row -> unpaidPassengers
    await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'SET-001',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });

    // 2. Confirmed with Pending payment -> unpaidPassengers
    const rPending = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 2,
      bookingCode: 'SET-002',
      channel: 'Web',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: rPending.id,
      amount: '650.00',
      method: 'MobileMoney',
      status: 'Pending',
      updatedAt: now,
    });

    // 3. Confirmed + Paid with amount differing from officialFare (650.00)
    const rPaidDiff = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 3,
      bookingCode: 'SET-003',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: rPaidDiff.id,
      amount: '520.25',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: 'TX-SET-003',
      updatedAt: now,
    });

    // 4. Walk-in paid by MobileMoney -> counted as MobileMoney, not cash
    const rWalkInMobileMoney = await db.orm.public.Reservation.create({
      tripId: trip.id,
      walkInName: 'WalkIn MobileMoney',
      walkInPhone: '+251911000222',
      seatNo: 4,
      bookingCode: 'SET-004',
      channel: 'WalkIn',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: rWalkInMobileMoney.id,
      amount: '410.50',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: 'TX-SET-004',
      updatedAt: now,
    });

    // 5. Web booking paid by OperatorCash -> counted as cash strictly by payment method
    const rWebCash = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 5,
      bookingCode: 'SET-005',
      channel: 'Web',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: rWebCash.id,
      amount: '300.15',
      method: 'OperatorCash',
      status: 'Paid',
      collectedByOperatorId: fx.operator.id,
      updatedAt: now,
    });

    // 6. Confirmed + RefundPending -> neither paid nor unpaid
    const rRefundPending = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 6,
      bookingCode: 'SET-006',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: rRefundPending.id,
      amount: '650.00',
      method: 'MobileMoney',
      status: 'RefundPending',
      txRef: 'TX-SET-006',
      updatedAt: now,
    });

    // 7. Confirmed + Refunded -> neither paid nor unpaid
    const rRefunded = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 7,
      bookingCode: 'SET-007',
      channel: 'USSD',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: rRefunded.id,
      amount: '650.00',
      method: 'MobileMoney',
      status: 'Refunded',
      txRef: 'TX-SET-007',
      updatedAt: now,
    });

    // 8. Locked reservation -> neither paid nor unpaid
    await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 8,
      bookingCode: 'SET-008',
      channel: 'Mobile',
      status: 'Locked',
      lockedUntil: new Date(now.getTime() + 10 * 60_000),
      updatedAt: now,
    });

    const singleRes = await getJson<{
      success: boolean;
      data: { settlement: Record<string, unknown> };
    }>(`/api/drivers/trips/${trip.id}/settlement`, fx.token);
    assert.equal(singleRes.status, 200);

    const ledger = singleRes.body.data.settlement;
    assert.equal(ledger['officialFareEtb'], 650);
    assert.equal(ledger['paidPassengers'], 3);
    assert.equal(ledger['unpaidPassengers'], 2);
    assert.equal(ledger['mobileMoneyPax'], 2);
    assert.equal(ledger['mobileMoneyEtb'], 930.75);
    assert.equal(ledger['walkInCashPax'], 1);
    assert.equal(ledger['walkInCashEtb'], 300.15);
    assert.equal(ledger['grossFaresEtb'], 1230.9);
    // 15% of 1230.90 is 184.635, rounded once on the total.
    assert.equal(ledger['taxPercent'], 15);
    assert.equal(ledger['taxEtb'], 184.64);
    assert.equal(ledger['netDriverPayoutEtb'], 1046.26);
    assert.equal(ledger['cashHandoverEtb'], 300.15);
    assert.equal(ledger['settledTotalEtb'], 0);
    assert.equal(ledger['outstandingEtb'], 1046.26);
    assert.equal(ledger['settlementStatus'], 'PENDING');
    assert.equal(ledger['settlement'], null);
  });

  it('computes PENDING, PARTIAL, SETTLED across multiple settlements with cents, excludes cancelled/rejected trips, and computes summary totals', async () => {
    const fx = await seedFixture();
    const now = new Date();

    const makePaidTrip = async (opts: {
      offsetHours: number;
      status: 'Approved' | 'Departed' | 'Arrived' | 'Cancelled' | 'Rejected';
      amounts: Array<{ amount: string; method: 'MobileMoney' | 'OperatorCash'; code: string }>;
    }) => {
      const trip = await db.orm.public.Trip.create({
        routeId: fx.route.id,
        stationId: fx.originStation.id,
        driverId: fx.driver.id,
        vehicleId: fx.vehicle.id,
        plannedDeparture: new Date(now.getTime() + opts.offsetHours * 60 * 60_000),
        status: opts.status,
        isFlagged: false,
        updatedAt: now,
      });

      for (let i = 0; i < opts.amounts.length; i += 1) {
        const entry = opts.amounts[i]!;
        const res = await db.orm.public.Reservation.create({
          tripId: trip.id,
          passengerId: fx.passenger.id,
          seatNo: i + 1,
          bookingCode: entry.code,
          channel: entry.method === 'OperatorCash' ? 'WalkIn' : 'Mobile',
          status: 'Confirmed',
          updatedAt: now,
        });
        await db.orm.public.Payment.create({
          reservationId: res.id,
          amount: entry.amount,
          method: entry.method,
          status: 'Paid',
          txRef: `TX-${entry.code}`,
          updatedAt: now,
        });
      }
      return trip;
    };

    // Trip A: no settlement (PENDING), fares 300.30 - tax 45.05 = 255.25
    const tripPending = await makePaidTrip({
      offsetHours: 1,
      status: 'Approved',
      amounts: [{ amount: '300.30', method: 'MobileMoney', code: 'PA-1' }],
    });

    // Trip B: partial settlement (PARTIAL), fares 450.55 - tax 67.58 = 382.97, settled = 150.25 -> outstanding = 232.72
    const tripPartial = await makePaidTrip({
      offsetHours: 2,
      status: 'Departed',
      amounts: [{ amount: '450.55', method: 'OperatorCash', code: 'PB-1' }],
    });
    const partialSettlement = await db.orm.public.DriverSettlement.create({
      tripId: tripPartial.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '150.25',
      settledAt: new Date(now.getTime() - 10_000),
    });

    // Trip C: two part settlements with cents (100.10 + 155.15 = 255.25) completing the payout after tax
    const tripSettled = await makePaidTrip({
      offsetHours: 3,
      status: 'Arrived',
      amounts: [
        { amount: '100.10', method: 'MobileMoney', code: 'PC-1' },
        { amount: '200.20', method: 'MobileMoney', code: 'PC-2' },
      ],
    });
    await db.orm.public.DriverSettlement.create({
      tripId: tripSettled.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '100.10',
      settledAt: new Date(now.getTime() - 20_000),
    });
    const secondPart = await db.orm.public.DriverSettlement.create({
      tripId: tripSettled.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '155.15',
      settledAt: new Date(now.getTime() - 5_000),
    });

    // Trip D: Cancelled trip with Paid reservation & settlement -> must be excluded
    const tripCancelled = await makePaidTrip({
      offsetHours: 4,
      status: 'Cancelled',
      amounts: [{ amount: '650.00', method: 'MobileMoney', code: 'PD-1' }],
    });
    await db.orm.public.DriverSettlement.create({
      tripId: tripCancelled.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '650.00',
      settledAt: now,
    });

    // Trip E: Rejected trip -> must be excluded
    await makePaidTrip({
      offsetHours: 5,
      status: 'Rejected',
      amounts: [{ amount: '650.00', method: 'MobileMoney', code: 'PE-1' }],
    });

    // The station approved only trip A.
    await db.orm.public.Approval.create({
      tripId: tripPending.id,
      operatorId: fx.operator.id,
      approvalCode: 'APR-SETTLE-A',
      capabilityPassed: true,
      decision: 'Approved',
      decidedAt: now,
    });

    const listRes = await getJson<{
      success: boolean;
      data: {
        summary: {
          totalGrossEtb: number;
          totalTaxEtb: number;
          totalNetPayoutEtb: number;
          totalSettledEtb: number;
          totalOutstandingEtb: number;
          settledTripsCount: number;
          partialTripsCount: number;
          pendingTripsCount: number;
        };
        settlements: Array<{
          tripId: string;
          netDriverPayoutEtb: number;
          settledTotalEtb: number;
          outstandingEtb: number;
          settlementStatus: string;
          settlement: { id: string; settledAmountEtb: number; verifiedByOperatorName: string | null } | null;
          payments: Array<{ id: string; amountEtb: number; paidAt: string }>;
          isApproved: boolean;
        }>;
      };
    }>('/api/drivers/settlements', fx.token);

    assert.equal(listRes.status, 200);
    const { summary, settlements } = listRes.body.data;

    assert.equal(settlements.length, 3);
    assert.equal(
      settlements.some((s) => s.tripId === tripCancelled.id),
      false,
    );

    const byTripId = new Map(settlements.map((s) => [s.tripId, s]));

    const pendingRow = byTripId.get(tripPending.id);
    assert.ok(pendingRow);
    assert.equal(pendingRow.settlementStatus, 'PENDING');
    assert.equal(pendingRow.settledTotalEtb, 0);
    assert.equal(pendingRow.outstandingEtb, 255.25);
    assert.equal(pendingRow.settlement, null);
    assert.equal(pendingRow.isApproved, true);

    const partialRow = byTripId.get(tripPartial.id);
    assert.ok(partialRow);
    assert.equal(partialRow.settlementStatus, 'PARTIAL');
    assert.equal(partialRow.settledTotalEtb, 150.25);
    assert.equal(partialRow.isApproved, false);
    assert.equal(partialRow.outstandingEtb, 232.72);
    assert.equal(partialRow.settlement?.id, partialSettlement.id);
    assert.equal(partialRow.settlement?.settledAmountEtb, 150.25);

    const settledRow = byTripId.get(tripSettled.id);
    assert.ok(settledRow);
    assert.equal(settledRow.settlementStatus, 'SETTLED');
    assert.equal(settledRow.settledTotalEtb, 255.25);
    assert.equal(settledRow.outstandingEtb, 0);
    assert.equal(settledRow.settlement?.id, secondPart.id);
    assert.equal(settledRow.settlement?.settledAmountEtb, 155.15);
    assert.equal(settledRow.settlement?.verifiedByOperatorName, 'Olit Operator');
    assert.deepEqual(pendingRow.payments, []);
    assert.deepEqual(partialRow.payments.map((p) => p.amountEtb), [150.25]);
    // Every part payment is listed, newest first.
    assert.equal(settledRow.payments.length, 2);
    assert.equal(settledRow.payments[0]?.id, secondPart.id);
    assert.equal(
      Math.round(settledRow.payments.reduce((sum, p) => sum + p.amountEtb * 100, 0)),
      25525,
    );

    assert.equal(summary.totalGrossEtb, 1051.15);
    assert.equal(summary.totalTaxEtb, 157.68);
    assert.equal(summary.totalNetPayoutEtb, 893.47);
    assert.equal(summary.totalSettledEtb, 405.5);
    assert.equal(summary.totalOutstandingEtb, 487.97);
    assert.equal(summary.settledTripsCount, 1);
    assert.equal(summary.partialTripsCount, 1);
    assert.equal(summary.pendingTripsCount, 1);
    assert.equal(
      summary.settledTripsCount + summary.partialTripsCount + summary.pendingTripsCount,
      settlements.length,
    );
  });

  it('never drops outstandingEtb below 0 when settlements exceed net payout', async () => {
    const fx = await seedFixture();
    const now = new Date();

    const trip = await db.orm.public.Trip.create({
      routeId: fx.route.id,
      stationId: fx.originStation.id,
      driverId: fx.driver.id,
      vehicleId: fx.vehicle.id,
      plannedDeparture: new Date(now.getTime() + 60 * 60_000),
      status: 'Arrived',
      isFlagged: false,
      updatedAt: now,
    });
    const res = await db.orm.public.Reservation.create({
      tripId: trip.id,
      passengerId: fx.passenger.id,
      seatNo: 1,
      bookingCode: 'OVR-1',
      channel: 'Mobile',
      status: 'Confirmed',
      updatedAt: now,
    });
    await db.orm.public.Payment.create({
      reservationId: res.id,
      amount: '200.00',
      method: 'MobileMoney',
      status: 'Paid',
      txRef: 'TX-OVR-1',
      updatedAt: now,
    });
    await db.orm.public.DriverSettlement.create({
      tripId: trip.id,
      driverId: fx.driver.id,
      operatorId: fx.operator.id,
      amount: '250.00',
      settledAt: now,
    });

    const singleRes = await getJson<{
      success: boolean;
      data: {
        settlement: {
          netDriverPayoutEtb: number;
          settledTotalEtb: number;
          outstandingEtb: number;
          settlementStatus: string;
        };
      };
    }>(`/api/drivers/trips/${trip.id}/settlement`, fx.token);

    assert.equal(singleRes.status, 200);
    assert.equal(singleRes.body.data.settlement.netDriverPayoutEtb, 170);
    assert.equal(singleRes.body.data.settlement.settledTotalEtb, 250);
    assert.equal(singleRes.body.data.settlement.outstandingEtb, 0);
    assert.equal(singleRes.body.data.settlement.settlementStatus, 'SETTLED');
  });
});
