import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  formatEthiopianDateTime,
  getEthiopianDate,
  getEthiopianDayBounds,
  getEthiopianHour,
  getEthiopianWindowSlot,
  isValidEthiopianDate,
} from '../../src/utils/ethiopianTime.js';

describe('ethiopianTime utility', () => {
  it('splits 20:59:59.999Z and 21:00:00.000Z on 24 December into different Ethiopian days', () => {
    const beforeMidnightEat = new Date('2026-12-24T20:59:59.999Z');
    const atMidnightEat = new Date('2026-12-24T21:00:00.000Z');

    assert.equal(getEthiopianDate(beforeMidnightEat), '2026-12-24');
    assert.equal(getEthiopianHour(beforeMidnightEat), 23);

    assert.equal(getEthiopianDate(atMidnightEat), '2026-12-25');
    assert.equal(getEthiopianHour(atMidnightEat), 0);

    const dec24Bounds = getEthiopianDayBounds('2026-12-24');
    assert.equal(dec24Bounds.start.toISOString(), '2026-12-23T21:00:00.000Z');
    assert.equal(dec24Bounds.end.toISOString(), '2026-12-24T21:00:00.000Z');

    assert.ok(beforeMidnightEat.getTime() >= dec24Bounds.start.getTime());
    assert.ok(beforeMidnightEat.getTime() < dec24Bounds.end.getTime());
    assert.equal(atMidnightEat.getTime() < dec24Bounds.end.getTime(), false);

    const dec25Bounds = getEthiopianDayBounds('2026-12-25');
    assert.equal(dec25Bounds.start.toISOString(), '2026-12-24T21:00:00.000Z');
    assert.equal(dec25Bounds.end.toISOString(), '2026-12-25T21:00:00.000Z');
    assert.ok(atMidnightEat.getTime() >= dec25Bounds.start.getTime());
    assert.ok(atMidnightEat.getTime() < dec25Bounds.end.getTime());
  });

  it('handles month and year boundaries accurately', () => {
    assert.equal(getEthiopianDate(new Date('2026-01-31T20:59:59.999Z')), '2026-01-31');
    assert.equal(getEthiopianDate(new Date('2026-01-31T21:00:00.000Z')), '2026-02-01');

    assert.equal(getEthiopianDate(new Date('2026-12-31T20:59:59.999Z')), '2026-12-31');
    assert.equal(getEthiopianDate(new Date('2026-12-31T21:00:00.000Z')), '2027-01-01');

    assert.equal(addDaysToEthiopianDate('2026-01-31', 1), '2026-02-01');
    assert.equal(addDaysToEthiopianDate('2026-02-28', 1), '2026-03-01');
    assert.equal(addDaysToEthiopianDate('2026-12-31', 1), '2027-01-01');
    assert.equal(addDaysToEthiopianDate('2027-01-01', -1), '2026-12-31');

    const yearEndBounds = getEthiopianDayBounds('2026-12-31');
    assert.equal(yearEndBounds.start.toISOString(), '2026-12-30T21:00:00.000Z');
    assert.equal(yearEndBounds.end.toISOString(), '2026-12-31T21:00:00.000Z');
  });

  it('supports leap day 29 February 2028', () => {
    assert.equal(isValidEthiopianDate('2028-02-29'), true);
    assert.equal(isValidEthiopianDate('2026-02-29'), false);

    assert.equal(getEthiopianDate(new Date('2028-02-28T21:00:00.000Z')), '2028-02-29');
    assert.equal(getEthiopianDate(new Date('2028-02-29T20:59:59.999Z')), '2028-02-29');
    assert.equal(getEthiopianDate(new Date('2028-02-29T21:00:00.000Z')), '2028-03-01');

    assert.equal(addDaysToEthiopianDate('2028-02-28', 1), '2028-02-29');
    assert.equal(addDaysToEthiopianDate('2028-02-29', 1), '2028-03-01');

    const leapBounds = getEthiopianDayBounds('2028-02-29');
    assert.equal(leapBounds.start.toISOString(), '2028-02-28T21:00:00.000Z');
    assert.equal(leapBounds.end.toISOString(), '2028-02-29T21:00:00.000Z');
  });

  it('maps 00:00, 01:59, and 23:59 Ethiopian time to the right two-hour windows', () => {
    const eat0000 = ethiopianDateHourToInstant('2026-12-25', 0, 0);
    const eat0159 = ethiopianDateHourToInstant('2026-12-25', 1, 59);
    const eat2359 = ethiopianDateHourToInstant('2026-12-25', 23, 59);

    assert.equal(eat0000.toISOString(), '2026-12-24T21:00:00.000Z');
    assert.equal(eat0159.toISOString(), '2026-12-24T22:59:00.000Z');
    assert.equal(eat2359.toISOString(), '2026-12-25T20:59:00.000Z');

    assert.deepEqual(getEthiopianWindowSlot(eat0000), { key: '00-02', label: '00–02h' });
    assert.deepEqual(getEthiopianWindowSlot(eat0159), { key: '00-02', label: '00–02h' });
    assert.deepEqual(getEthiopianWindowSlot(eat2359), { key: '22-24', label: '22–24h' });
  });

  it('resolves "tomorrow 08:00" EAT differently when asked at 20:30Z vs 21:30Z', () => {
    const askedAt2030Z = new Date('2026-12-24T20:30:00.000Z'); // 2026-12-24 23:30 EAT
    const askedAt2130Z = new Date('2026-12-24T21:30:00.000Z'); // 2026-12-25 00:30 EAT

    const tomorrowFrom2030Z = ethiopianDateHourToInstant(
      addDaysToEthiopianDate(getEthiopianDate(askedAt2030Z), 1),
      8,
    );
    assert.equal(tomorrowFrom2030Z.toISOString(), '2026-12-25T05:00:00.000Z');
    assert.equal(formatEthiopianDateTime(tomorrowFrom2030Z), '2026-12-25 08:00 EAT');

    const tomorrowFrom2130Z = ethiopianDateHourToInstant(
      addDaysToEthiopianDate(getEthiopianDate(askedAt2130Z), 1),
      8,
    );
    assert.equal(tomorrowFrom2130Z.toISOString(), '2026-12-26T05:00:00.000Z');
    assert.equal(formatEthiopianDateTime(tomorrowFrom2130Z), '2026-12-26 08:00 EAT');
  });

  it('formats display text in YYYY-MM-DD HH:mm EAT', () => {
    assert.equal(
      formatEthiopianDateTime(new Date('2026-12-24T22:30:00.000Z')),
      '2026-12-25 01:30 EAT',
    );
    assert.equal(
      formatEthiopianDateTime(new Date('2026-12-24T20:59:59.999Z')),
      '2026-12-24 23:59 EAT',
    );
    assert.equal(
      formatEthiopianDateTime(new Date('2026-06-15T05:05:00.000Z')),
      '2026-06-15 08:05 EAT',
    );
  });

  it('rejects malformed and impossible calendar dates and invalid inputs', () => {
    const badDates = [
      '2026-02-30',
      '2026-02-29',
      '1900-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
      '2026-2-5',
      'not-a-date',
    ];

    for (const bad of badDates) {
      assert.equal(isValidEthiopianDate(bad), false, `Expected ${bad} to be invalid`);
      assert.throws(() => getEthiopianDayBounds(bad));
      assert.throws(() => addDaysToEthiopianDate(bad, 1));
      assert.throws(() => ethiopianDateHourToInstant(bad, 8));
    }

    assert.throws(() => ethiopianDateHourToInstant('2026-12-25', 24));
    assert.throws(() => ethiopianDateHourToInstant('2026-12-25', -1));
    assert.throws(() => ethiopianDateHourToInstant('2026-12-25', 8, 60));
    assert.throws(() => addDaysToEthiopianDate('2026-12-25', 1.5));
    assert.throws(() => getEthiopianDate(new Date('invalid')));
  });
});
