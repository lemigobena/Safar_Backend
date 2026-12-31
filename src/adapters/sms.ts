import crypto from 'node:crypto';
import { formatEthiopianDateTime } from '../utils/ethiopianTime.js';
import type { LanguageCode } from '../utils/jwt.js';
import { normalizeEthiopianPhone } from '../utils/response.js';

export interface DispatchedSms {
  providerMessageId: string;
  to: string;
  lang: LanguageCode;
  message: string;
  delivered: true;
  mode: 'simulated';
  sentAt: string;
  metadata?: Record<string, unknown>;
}

export interface DriverTripAlertSmsParams {
  lang: LanguageCode;
  event: 'DELAYED' | 'CANCELLED';
  origin: string;
  destination: string;
  plannedDeparture: Date | string;
  delayMinutes?: number;
  totalDelayMinutes?: number;
  estimatedDeparture?: Date | string | null;
  reason: string;
  bookingCode: string;
}

export interface SendSmsParams {
  to: string;
  message: string;
  lang: LanguageCode;
  metadata?: Record<string, unknown>;
}

const recentSimulatedSms: DispatchedSms[] = [];

export function getRecentSimulatedSms(): readonly DispatchedSms[] {
  return [...recentSimulatedSms];
}

export function clearRecentSimulatedSms(): void {
  recentSimulatedSms.length = 0;
}

function formatDepartureShort(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  return formatEthiopianDateTime(date);
}

const TRAFFIC_HIGHWAY_REASON: Record<LanguageCode, string> = {
  EN: 'Traffic / Highway',
  AM: 'የትራፊክ መጨናነቅ / አውራ ጎዳና',
  AO: 'Tiraafika / Daandii Guddaa',
};

const DRIVER_TRIP_ALERT_REASONS = new Map<string, Record<LanguageCode, string>>([
  ['traffic / highway', TRAFFIC_HIGHWAY_REASON],
  [
    'mechanical check',
    {
      EN: 'Mechanical Check',
      AM: 'የሜካኒክ ምርመራ',
      AO: "Sakatta'iinsa Makaanikaa",
    },
  ],
  [
    'road / weather',
    {
      EN: 'Road / Weather',
      AM: 'የመንገድ / የአየር ሁኔታ',
      AO: 'Haala Daandii / Qilleensaa',
    },
  ],
  [
    'driver unavailable',
    {
      EN: 'Driver unavailable',
      AM: 'አሽከርካሪው መገኘት አልቻለም',
      AO: 'Konkolaachisaan argamuu hin dandeenye',
    },
  ],
  ['traffic / highway delay reported via *842#', TRAFFIC_HIGHWAY_REASON],
  [
    'cancelled by driver via *842#',
    {
      EN: 'Cancelled by driver',
      AM: 'በአሽከርካሪው ተሰርዟል',
      AO: 'Konkolaachisaan haqame',
    },
  ],
]);

/** Translates a known driver trip delay or cancellation reason into `lang`, preserving custom reasons unchanged. */
export function translateDriverTripAlertReason(reason: string, lang: LanguageCode): string {
  const translations = DRIVER_TRIP_ALERT_REASONS.get(reason.trim().toLowerCase());
  if (!translations) {
    return reason;
  }
  return translations[lang] ?? translations.EN;
}

export function formatDriverTripAlertSms(params: DriverTripAlertSmsParams): string {
  const totalMins = params.totalDelayMinutes ?? params.delayMinutes ?? 0;
  const reason = translateDriverTripAlertReason(params.reason, params.lang);

  if (params.event === 'DELAYED') {
    const plannedDate =
      typeof params.plannedDeparture === 'string'
        ? new Date(params.plannedDeparture)
        : params.plannedDeparture;
    const resolvedNewDep =
      params.estimatedDeparture != null
        ? params.estimatedDeparture
        : Number.isNaN(plannedDate.getTime())
          ? params.plannedDeparture
          : new Date(plannedDate.getTime() + totalMins * 60_000);
    const newDep = formatDepartureShort(resolvedNewDep);

    switch (params.lang) {
      case 'AM':
        return `ሳፋር ማሳሰቢያ: ጉዞዎ (${params.origin} -> ${params.destination}፣ ኮድ ${params.bookingCode}) በጠቅላላው በ${totalMins} ደቂቃ ዘግይቷል። ምክንያት: ${reason}። አዲሱ መነሻ ሰዓት: ${newDep}።`;
      case 'AO':
        return `Beeksisa Safar: Imalli keessan (${params.origin} -> ${params.destination}, koodii ${params.bookingCode}) walumaagalatti daqiiqaa ${totalMins} tureera. Sababa: ${reason}. Yeroo ka'umsaa haaraa: ${newDep}.`;
      case 'EN':
      default:
        return `Safar Alert: Your trip (${params.origin} -> ${params.destination}, code ${params.bookingCode}) is delayed by ${totalMins}m total. Reason: ${reason}. New departure: ${newDep}.`;
    }
  }

  switch (params.lang) {
    case 'AM':
      return `ሳፋር ማሳሰቢያ: ጉዞዎ (${params.origin} -> ${params.destination}፣ ኮድ ${params.bookingCode}) ተሰርዟል። ምክንያት: ${reason}። ተመላሽ ገንዘብ በሂደት ላይ ነው።`;
    case 'AO':
      return `Beeksisa Safar: Imalli keessan (${params.origin} -> ${params.destination}, koodii ${params.bookingCode}) haqameera. Sababa: ${reason}. Deebiin kaffaltii adeemsarra jira.`;
    case 'EN':
    default:
      return `Safar Alert: Your trip (${params.origin} -> ${params.destination}, code ${params.bookingCode}) has been cancelled. Reason: ${reason}. Refund tracking initiated.`;
  }
}

export function formatDriverTripAnnouncedSms(params: {
  lang: LanguageCode;
  origin: string;
  destination: string;
  plateNo: string;
  plannedDeparture: string;
  fareEtb: number;
}): string {
  const dep = formatDepartureShort(params.plannedDeparture);
  switch (params.lang) {
    case 'AM':
      return `ሳፋር (*842#): ጉዞዎ ታትሟል! ${params.origin} -> ${params.destination} (${params.plateNo}) | ሰዓት: ${dep} | ታሪፍ: ${params.fareEtb} ብር።`;
    case 'AO':
      return `Safar (*842#): Imalli keessan maxxanfameera! ${params.origin} -> ${params.destination} (${params.plateNo}) | Yeroo: ${dep} | Gatii: ${params.fareEtb} ETB.`;
    case 'EN':
    default:
      return `Safar (*842#): Trip announced! ${params.origin} -> ${params.destination} (${params.plateNo}) | Dep: ${dep} | MoL Fare: ${params.fareEtb} ETB.`;
  }
}

/** In every language, because a new driver has not chosen one yet. */
export function formatDriverPinSms(pin: string): string {
  return [
    `Safar: your driver account is ready. Your first PIN is ${pin}. Change it after you sign in.`,
    `ሳፋር፦ የአሽከርካሪ መለያዎ ዝግጁ ነው። የመጀመሪያ ፒንዎ ${pin} ነው። ከገቡ በኋላ ይቀይሩት።`,
    `Safar: herregni konkolaachisaa keessan qophaa'eera. PIN jalqabaa keessan ${pin} dha. Erga seentanii booda jijjiiraa.`,
  ].join('\n');
}

export function formatQueueRequestRejectedSms(params: {
  lang: LanguageCode;
  origin: string;
  destination: string;
  plannedDeparture: Date | string;
  reason: string;
}): string {
  const dep = formatDepartureShort(params.plannedDeparture);
  switch (params.lang) {
    case 'AM':
      return `ሳፋር (*842#): ${params.origin} -> ${params.destination} (${dep}) ወረፋውን ለመውሰድ ያቀረቡት ጥያቄ ውድቅ ሆኗል። ምክንያት: ${params.reason}።`;
    case 'AO':
      return `Safar (*842#): Gaaffiin hiriira ${params.origin} -> ${params.destination} (${dep}) fudhachuuf dhiyeessitan hin fudhatamne. Sababa: ${params.reason}.`;
    case 'EN':
    default:
      return `Safar (*842#): Your request to take the queue ${params.origin} -> ${params.destination} (${dep}) was rejected. Reason: ${params.reason}.`;
  }
}

type SmsSenderOverride = (params: SendSmsParams) => Promise<DispatchedSms>;
let smsSenderOverride: SmsSenderOverride | null = null;

export function setSmsSenderOverride(handler: SmsSenderOverride | null): void {
  smsSenderOverride = handler;
}

/**
 * Simulates SMS dispatch for prototype runs.
 * Swap with live Ethio Telecom / SMS gateway HTTP adapter in production.
 */
export async function sendSms(params: SendSmsParams): Promise<DispatchedSms> {
  if (smsSenderOverride) {
    return smsSenderOverride(params);
  }

  const record: DispatchedSms = {
    providerMessageId: `SMS-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
    to: normalizeEthiopianPhone(params.to),
    lang: params.lang,
    message: params.message,
    delivered: true,
    mode: 'simulated',
    sentAt: new Date().toISOString(),
    ...(params.metadata !== undefined ? { metadata: params.metadata } : {}),
  };

  recentSimulatedSms.push(record);
  if (recentSimulatedSms.length > 200) {
    recentSimulatedSms.shift();
  }

  return record;
}
