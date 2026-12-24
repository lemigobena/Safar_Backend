import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatDriverTripAlertSms,
  translateDriverTripAlertReason,
} from '../../src/adapters/ussdSms.adapter.js';
import type { LanguageCode } from '../../src/utils/jwt.js';

interface ReasonTestCase {
  label: string;
  input: string;
  variantInput: string;
  expected: Record<LanguageCode, string>;
}

const KNOWN_REASON_CASES: readonly ReasonTestCase[] = [
  {
    label: 'Traffic / Highway',
    input: 'Traffic / Highway',
    variantInput: '  tRaFfIc / hIgHwAy  ',
    expected: {
      EN: 'Traffic / Highway',
      AM: 'የትራፊክ መጨናነቅ / አውራ ጎዳና',
      AO: 'Tiraafika / Daandii Guddaa',
    },
  },
  {
    label: 'Mechanical Check',
    input: 'Mechanical Check',
    variantInput: ' mechanical check\t',
    expected: {
      EN: 'Mechanical Check',
      AM: 'የሜካኒክ ምርመራ',
      AO: "Sakatta'iinsa Makaanikaa",
    },
  },
  {
    label: 'Road / Weather',
    input: 'Road / Weather',
    variantInput: '  ROAD / WEATHER ',
    expected: {
      EN: 'Road / Weather',
      AM: 'የመንገድ / የአየር ሁኔታ',
      AO: 'Haala Daandii / Qilleensaa',
    },
  },
  {
    label: 'Traffic / Highway delay reported via *842#',
    input: 'Traffic / Highway delay reported via *842#',
    variantInput: '  traffic / highway DELAY reported VIA *842# ',
    expected: {
      EN: 'Traffic / Highway',
      AM: 'የትራፊክ መጨናነቅ / አውራ ጎዳና',
      AO: 'Tiraafika / Daandii Guddaa',
    },
  },
  {
    label: 'Cancelled by driver via *842#',
    input: 'Cancelled by driver via *842#',
    variantInput: ' CANCELLED BY DRIVER VIA *842#  ',
    expected: {
      EN: 'Cancelled by driver',
      AM: 'በአሽከርካሪው ተሰርዟል',
      AO: 'Konkolaachisaan haqame',
    },
  },
];

const LANGUAGES: readonly LanguageCode[] = ['EN', 'AM', 'AO'];

describe('driver trip alert SMS reason localization', () => {
  for (const row of KNOWN_REASON_CASES) {
    it(`translates "${row.label}" into EN, AM, and AO (exact, trimmed, and case-insensitive)`, () => {
      for (const lang of LANGUAGES) {
        assert.equal(translateDriverTripAlertReason(row.input, lang), row.expected[lang]);
        assert.equal(translateDriverTripAlertReason(row.variantInput, lang), row.expected[lang]);
      }
    });
  }

  it('localizes the reason in DELAYED SMS for EN, AM, and AO', () => {
    const base = {
      event: 'DELAYED' as const,
      origin: 'Addis Ababa',
      destination: 'Adama',
      plannedDeparture: '2026-12-24T05:00:00.000Z',
      totalDelayMinutes: 30,
      bookingCode: 'B-101',
    };

    assert.equal(
      formatDriverTripAlertSms({
        ...base,
        lang: 'EN',
        reason: 'Traffic / Highway delay reported via *842#',
      }),
      'Safar Alert: Your trip (Addis Ababa -> Adama, code B-101) is delayed by 30m total. Reason: Traffic / Highway. New departure: 2026-12-24 08:30 EAT.',
    );
    assert.equal(
      formatDriverTripAlertSms({
        ...base,
        lang: 'AM',
        reason: 'Traffic / Highway delay reported via *842#',
      }),
      'ሳፋር ማሳሰቢያ: ጉዞዎ (Addis Ababa -> Adama፣ ኮድ B-101) በጠቅላላው በ30 ደቂቃ ዘግይቷል። ምክንያት: የትራፊክ መጨናነቅ / አውራ ጎዳና። አዲሱ መነሻ ሰዓት: 2026-12-24 08:30 EAT።',
    );
    assert.equal(
      formatDriverTripAlertSms({
        ...base,
        lang: 'AO',
        reason: 'Traffic / Highway delay reported via *842#',
      }),
      "Beeksisa Safar: Imalli keessan (Addis Ababa -> Adama, koodii B-101) walumaagalatti daqiiqaa 30 tureera. Sababa: Tiraafika / Daandii Guddaa. Yeroo ka'umsaa haaraa: 2026-12-24 08:30 EAT.",
    );
  });

  it('localizes the reason in CANCELLED SMS for EN, AM, and AO', () => {
    const base = {
      event: 'CANCELLED' as const,
      origin: 'Addis Ababa',
      destination: 'Adama',
      plannedDeparture: '2026-12-24T05:00:00.000Z',
      bookingCode: 'B-202',
    };

    assert.equal(
      formatDriverTripAlertSms({
        ...base,
        lang: 'EN',
        reason: 'Cancelled by driver via *842#',
      }),
      'Safar Alert: Your trip (Addis Ababa -> Adama, code B-202) has been cancelled. Reason: Cancelled by driver. Refund tracking initiated.',
    );
    assert.equal(
      formatDriverTripAlertSms({
        ...base,
        lang: 'AM',
        reason: 'Cancelled by driver via *842#',
      }),
      'ሳፋር ማሳሰቢያ: ጉዞዎ (Addis Ababa -> Adama፣ ኮድ B-202) ተሰርዟል። ምክንያት: በአሽከርካሪው ተሰርዟል። ተመላሽ ገንዘብ በሂደት ላይ ነው።',
    );
    assert.equal(
      formatDriverTripAlertSms({
        ...base,
        lang: 'AO',
        reason: 'Cancelled by driver via *842#',
      }),
      'Beeksisa Safar: Imalli keessan (Addis Ababa -> Adama, koodii B-202) haqameera. Sababa: Konkolaachisaan haqame. Deebiin kaffaltii adeemsarra jira.',
    );
  });

  it('keeps a custom reason typed by the driver unchanged across all languages and both events', () => {
    const typedReason = '  Flat Tire near Modjo  ';

    for (const lang of LANGUAGES) {
      assert.equal(translateDriverTripAlertReason(typedReason, lang), typedReason);
      assert.equal(translateDriverTripAlertReason('toString', lang), 'toString');

      const delayedSms = formatDriverTripAlertSms({
        lang,
        event: 'DELAYED',
        origin: 'Addis Ababa',
        destination: 'Adama',
        plannedDeparture: '2026-12-24T05:00:00.000Z',
        delayMinutes: 15,
        reason: typedReason,
        bookingCode: 'B-303',
      });
      assert.equal(delayedSms.includes(typedReason), true);

      const cancelledSms = formatDriverTripAlertSms({
        lang,
        event: 'CANCELLED',
        origin: 'Addis Ababa',
        destination: 'Adama',
        plannedDeparture: '2026-12-24T05:00:00.000Z',
        reason: typedReason,
        bookingCode: 'B-303',
      });
      assert.equal(cancelledSms.includes(typedReason), true);
    }
  });
});
