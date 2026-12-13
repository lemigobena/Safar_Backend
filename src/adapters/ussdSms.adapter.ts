import crypto from 'node:crypto';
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
  reason: string;
  bookingCode: string;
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
  return `${date.toISOString().replace('T', ' ').slice(0, 16)} UTC`;
}

export function formatDriverTripAlertSms(params: DriverTripAlertSmsParams): string {
  const dep = formatDepartureShort(params.plannedDeparture);
  const mins = params.delayMinutes ?? 0;

  if (params.event === 'DELAYED') {
    switch (params.lang) {
      case 'AM':
        return `ሳፋር ማሳሰቢያ: ጉዞዎ (${params.origin} -> ${params.destination}፣ ኮድ ${params.bookingCode}) በ${mins} ደቂቃ ዘግይቷል። ምክንያት: ${params.reason}። የታቀደ ሰዓት: ${dep}።`;
      case 'AO':
        return `Beeksisa Safar: Imalli keessan (${params.origin} -> ${params.destination}, koodii ${params.bookingCode}) daqiiqaa ${mins} turuu danda'a. Sababa: ${params.reason}. Yeroo karoorfame: ${dep}.`;
      case 'EN':
      default:
        return `Safar Alert: Your trip (${params.origin} -> ${params.destination}, code ${params.bookingCode}) is delayed by ${mins}m. Reason: ${params.reason}. Scheduled: ${dep}.`;
    }
  }

  switch (params.lang) {
    case 'AM':
      return `ሳፋር ማሳሰቢያ: ጉዞዎ (${params.origin} -> ${params.destination}፣ ኮድ ${params.bookingCode}) ተሰርዟል። ምክንያት: ${params.reason}። ተመላሽ ገንዘብ በሂደት ላይ ነው።`;
    case 'AO':
      return `Beeksisa Safar: Imalli keessan (${params.origin} -> ${params.destination}, koodii ${params.bookingCode}) haqameera. Sababa: ${params.reason}. Deebiin kaffaltii adeemsarra jira.`;
    case 'EN':
    default:
      return `Safar Alert: Your trip (${params.origin} -> ${params.destination}, code ${params.bookingCode}) has been cancelled. Reason: ${params.reason}. Refund tracking initiated.`;
  }
}

/**
 * Simulates SMS dispatch for prototype runs.
 * Swap with live Ethio Telecom / SMS gateway HTTP adapter in production.
 */
export async function sendSms(params: {
  to: string;
  message: string;
  lang: LanguageCode;
  metadata?: Record<string, unknown>;
}): Promise<DispatchedSms> {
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
