import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDemandTripApprovedSms,
  orderAndBatchDemandRequests,
} from '../../src/modules/notifications/demandNotifications.service.js';

test('orderAndBatchDemandRequests prioritizes matching 2h EAT window then strict FIFO', () => {
  // Trip departs 2026-12-30 09:00 EAT (06:00 UTC) -> window 08-10 EAT
  const tripDeparture = new Date('2026-12-30T06:00:00.000Z');

  const requests = [
    {
      id: 'req-other-early',
      passengerId: 'p1',
      // 14:00 EAT (11:00 UTC) -> window 14-16 EAT
      requestedDate: new Date('2026-12-30T11:00:00.000Z'),
      seatsRequested: 2,
      createdAt: new Date('2026-12-29T07:00:00.000Z'),
    },
    {
      id: 'req-match-b',
      passengerId: 'p2',
      // 08:00 EAT (05:00 UTC) -> window 08-10 EAT
      requestedDate: new Date('2026-12-30T05:00:00.000Z'),
      seatsRequested: 3,
      createdAt: new Date('2026-12-29T08:00:00.000Z'),
    },
    {
      id: 'req-match-a',
      passengerId: 'p3',
      requestedDate: new Date('2026-12-30T05:00:00.000Z'),
      seatsRequested: 2,
      createdAt: new Date('2026-12-29T08:00:00.000Z'),
    },
    {
      id: 'req-match-late',
      passengerId: 'p4',
      requestedDate: new Date('2026-12-30T05:00:00.000Z'),
      seatsRequested: 4,
      createdAt: new Date('2026-12-29T09:00:00.000Z'),
    },
  ];

  const allocation = orderAndBatchDemandRequests(requests, tripDeparture, 5);

  assert.deepEqual(
    allocation.priority.map((e) => ({ id: e.request.id, pos: e.fifoPosition })),
    [
      { id: 'req-match-a', pos: 1 },
      { id: 'req-match-b', pos: 2 },
    ],
  );
  assert.equal(allocation.seatsAllocated, 5);
  assert.equal(allocation.remainingSeats, 0);
  assert.deepEqual(
    allocation.waitlist.map((e) => ({ id: e.request.id, pos: e.fifoPosition })),
    [
      { id: 'req-match-late', pos: 3 },
      { id: 'req-other-early', pos: 4 },
    ],
  );
});

test('formatDemandTripApprovedSms renders EN, AM, and AO with queue position', () => {
  const base = {
    origin: 'Addis Ababa',
    destination: 'Adama',
    plannedDeparture: new Date('2026-12-30T06:00:00.000Z'),
    fareEtb: 220,
    fifoPosition: 1,
    seatsRequested: 2,
  };

  const en = formatDemandTripApprovedSms({ ...base, lang: 'EN' });
  const am = formatDemandTripApprovedSms({ ...base, lang: 'AM' });
  const ao = formatDemandTripApprovedSms({ ...base, lang: 'AO' });

  assert.ok(en.includes('#1'));
  assert.ok(en.includes('220 ETB'));
  assert.ok(am.includes('#1'));
  assert.ok(ao.includes('#1'));
});
