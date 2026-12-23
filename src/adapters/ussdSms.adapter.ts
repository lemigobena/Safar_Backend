import crypto from 'node:crypto';
import { db } from '../config/db.js';
import { getDriverDemand } from '../modules/drivers/drivers.service.js';
import {
  announceDriverTrip,
  listDriverTrips,
  reportDriverTripDelayOrCancel,
} from '../modules/trips/trips.service.js';
import { getDriverVehicles } from '../modules/vehicles/vehicles.service.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  formatEthiopianDateTime,
  getEthiopianDate,
} from '../utils/ethiopianTime.js';
import type { LanguageCode } from '../utils/jwt.js';
import { decimalToNumber, normalizeEthiopianPhone } from '../utils/response.js';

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

export interface UssdRequestInput {
  sessionId: string;
  phoneNumber: string;
  text: string;
  serviceCode: string;
}

export interface UssdResponsePayload {
  sessionId: string;
  type: 'CON' | 'END';
  lang: LanguageCode;
  response: string;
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

export function formatDriverTripAlertSms(params: DriverTripAlertSmsParams): string {
  const totalMins = params.totalDelayMinutes ?? params.delayMinutes ?? 0;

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
        return `ሳፋር ማሳሰቢያ: ጉዞዎ (${params.origin} -> ${params.destination}፣ ኮድ ${params.bookingCode}) በጠቅላላው በ${totalMins} ደቂቃ ዘግይቷል። ምክንያት: ${params.reason}። አዲሱ መነሻ ሰዓት: ${newDep}።`;
      case 'AO':
        return `Beeksisa Safar: Imalli keessan (${params.origin} -> ${params.destination}, koodii ${params.bookingCode}) walumaagalatti daqiiqaa ${totalMins} tureera. Sababa: ${params.reason}. Yeroo ka'umsaa haaraa: ${newDep}.`;
      case 'EN':
      default:
        return `Safar Alert: Your trip (${params.origin} -> ${params.destination}, code ${params.bookingCode}) is delayed by ${totalMins}m total. Reason: ${params.reason}. New departure: ${newDep}.`;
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

export interface SendSmsParams {
  to: string;
  message: string;
  lang: LanguageCode;
  metadata?: Record<string, unknown>;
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

interface UssdMessages {
  mainMenu: string;
  driverMenu: string;
  driverNotRegistered: string;
  noActiveTrips: string;
  noRoutes: string;
  invalidOption: string;
  chooseRoute: string;
  chooseDepartureSlot: string;
  chooseTrip: string;
  chooseDelayOrCancel: string;
  passengerWebHint: string;
}

const USSD_STRINGS: Record<LanguageCode, UssdMessages> = {
  EN: {
    mainMenu:
      'Safar (*842#)\n1. Search & Book Trip\n2. Check Booking\n3. Cancel Seat Hold\n4. Driver menu',
    driverMenu:
      'Safar Driver Menu\n1. View Demand (Out/Return)\n2. Announce Intended Trip\n3. My Trips & APR Status\n4. Report Delay / Cancel',
    driverNotRegistered:
      'Phone not registered as an active Safar Driver. Visit a Station Operator with your National ID.',
    noActiveTrips: 'No active trips found for your driver profile.',
    noRoutes: 'No active routes are currently available.',
    invalidOption: 'Invalid menu selection. Dial *842# to try again.',
    chooseRoute: 'Select route to announce:',
    chooseDepartureSlot: 'Select departure window:\n1. In 2 hours\n2. In 4 hours\n3. Tomorrow 08:00 EAT',
    chooseTrip: 'Select trip to update:',
    chooseDelayOrCancel: 'Update trip:\n1. Report Delay (+30m)\n2. Cancel Trip',
    passengerWebHint: 'Passenger booking via *842# is handled by the Passenger gateway module.',
  },
  AM: {
    mainMenu:
      'ሳፋር (*842#)\n1. ጉዞ ፈልግና ያዝ\n2. ትኬት አረጋግጥ\n3. የተያዘ መቀመጫ ሰርዝ\n4. የአሽከርካሪ ምናሌ',
    driverMenu:
      'የሳፋር አሽከርካሪ ምናሌ\n1. የመንገደኞች ፍላጎት እይ\n2. የታቀደ ጉዞ አሳውቅ\n3. ጉዞዎቼ እና APR\n4. መዘግየት / መሰረዝ አሳውቅ',
    driverNotRegistered:
      'ስልክዎ እንደ ሳፋር አሽከርካሪ አልተመዘገበም። እባክዎ በመታወቂያዎ ጣቢያ ይመዝገቡ።',
    noActiveTrips: 'ንቁ ጉዞዎች አልተገኙም።',
    noRoutes: 'ንቁ መስመሮች አልተገኙም።',
    invalidOption: 'ልክ ያልሆነ ምርጫ። *842# ደውለው እንደገና ይሞክሩ።',
    chooseRoute: 'ለማሳወቅ መስመር ይምረጡ:',
    chooseDepartureSlot: 'የመነሻ ሰዓት ይምረጡ:\n1. ከ2 ሰዓት በኋላ\n2. ከ4 ሰዓት በኋላ\n3. ነገ 08:00 EAT',
    chooseTrip: 'ለማዘመን ጉዞ ይምረጡ:',
    chooseDelayOrCancel: 'ጉዞ አዘምን:\n1. መዘግየት (+30 ደቂቃ)\n2. ጉዞ ሰርዝ',
    passengerWebHint: 'የመንገደኞች ምናሌ በተሳፋሪ አገልግሎት በኩል ይሰራል።',
  },
  AO: {
    mainMenu:
      'Safar (*842#)\n1. Imala Barbaadi\n2. Tikkeettii Mirkaneessi\n3. Qabannaa Haqi\n4. Baafata Konkolaachisaa',
    driverMenu:
      'Baafata Konkolaachisaa Safar\n1. Fedhii Imaltootaa Ilaali\n2. Imala Beeksisi\n3. Imala Koo & APR\n4. Turtii / Haquu Gabaasi',
    driverNotRegistered:
      'Bilbilli keessan akka konkolaachisaa Safar hin galmoofne. Waraqaa eenyummaatiin buufata dhaqaa.',
    noActiveTrips: 'Imalli hojiirra jiru hin argamne.',
    noRoutes: 'Sararri hojiirra jiru hin argamne.',
    invalidOption: 'Filannoo dogoggoraa. Irra deebi\'uuf *842# bilbilaa.',
    chooseRoute: 'Sarara beeksisuuf filadhu:',
    chooseDepartureSlot: 'Yeroo ka\'umsaa filadhu:\n1. Sa\'aatii 2 booda\n2. Sa\'aatii 4 booda\n3. Boru 08:00 EAT',
    chooseTrip: 'Imala fooyyessuuf filadhu:',
    chooseDelayOrCancel: 'Imala fooyyessi:\n1. Turtii (+30m)\n2. Imala Haqi',
    passengerWebHint: 'Tajaajilli imalaa karaa kutaa imalaatiin hojjeta.',
  },
};

function resolveLanguageChoice(token: string | undefined): LanguageCode | null {
  if (token === '1') return 'EN';
  if (token === '2') return 'AM';
  if (token === '3') return 'AO';
  return null;
}

function makeUssdResponse(
  sessionId: string,
  type: 'CON' | 'END',
  response: string,
  lang: LanguageCode = 'EN',
): UssdResponsePayload {
  return { sessionId, type, lang, response };
}

function computeSlotDate(slotChoice: string | undefined, now: Date = new Date()): Date | null {
  if (slotChoice === '1') return new Date(now.getTime() + 2 * 60 * 60_000);
  if (slotChoice === '2') return new Date(now.getTime() + 4 * 60 * 60_000);
  if (slotChoice === '3') {
    const tomorrowEt = addDaysToEthiopianDate(getEthiopianDate(now), 1);
    return ethiopianDateHourToInstant(tomorrowEt, 8);
  }
  return null;
}

export async function handleUssdRequest(input: UssdRequestInput): Promise<UssdResponsePayload> {
  const normalizedPhone = normalizeEthiopianPhone(input.phoneNumber);
  const rawText = input.text.trim();
  const isDirectDriverShortcut = input.serviceCode.trim() === '*842*4#';

  if (rawText === '' && !isDirectDriverShortcut) {
    return makeUssdResponse(
      input.sessionId,
      'CON',
      'Welcome to Safar (*842#)\n1. English\n2. አማርኛ (Amharic)\n3. Afaan Oromo',
      'EN',
    );
  }

  const parts = rawText === '' ? [] : rawText.split('*');

  let lang: LanguageCode = 'EN';
  let menuTokens: string[];

  if (isDirectDriverShortcut) {
    const driverLookup = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
    lang = driverLookup?.preferredLang ?? 'EN';
    menuTokens = ['4', ...parts];
  } else {
    const chosenLang = resolveLanguageChoice(parts[0]);
    if (!chosenLang) {
      return makeUssdResponse(input.sessionId, 'END', USSD_STRINGS.EN.invalidOption, 'EN');
    }
    lang = chosenLang;
    menuTokens = parts.slice(1);
  }

  const t = USSD_STRINGS[lang];

  if (menuTokens.length === 0) {
    return makeUssdResponse(input.sessionId, 'CON', t.mainMenu, lang);
  }

  const mainSelection = menuTokens[0];
  if (mainSelection !== '4') {
    if (mainSelection === '1' || mainSelection === '2' || mainSelection === '3') {
      return makeUssdResponse(input.sessionId, 'END', t.passengerWebHint, lang);
    }
    return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
  }

  const driver = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
  if (!driver || !driver.isActive) {
    return makeUssdResponse(input.sessionId, 'END', t.driverNotRegistered, lang);
  }

  const driverTokens = menuTokens.slice(1);
  if (driverTokens.length === 0) {
    return makeUssdResponse(input.sessionId, 'CON', t.driverMenu, lang);
  }

  const action = driverTokens[0];

  // 1. View Outbound & Return Demand
  if (action === '1') {
    const demand = await getDriverDemand({});
    if (demand.corridors.length === 0) {
      return makeUssdResponse(input.sessionId, 'END', t.noRoutes, lang);
    }
    const lines = demand.corridors.slice(0, 4).map(
      (c, idx) =>
        `${idx + 1}. ${c.label}: Out ${c.outbound.totalWaiting} | Ret ${c.returnDirection.totalWaiting} (${c.officialFareEtb} ETB)`,
    );
    return makeUssdResponse(
      input.sessionId,
      'END',
      `Demand (${demand.date}):\n${lines.join('\n')}`,
      lang,
    );
  }

  // 2. Announce Intended Trip
  if (action === '2') {
    const routes = await db.orm.public.Route.where({ isActive: true })
      .include('originStation')
      .include('destinationStation')
      .all();

    if (routes.length === 0) {
      return makeUssdResponse(input.sessionId, 'END', t.noRoutes, lang);
    }

    if (driverTokens.length === 1) {
      const routeLines = routes.slice(0, 5).map((r, idx) => {
        const origin = r.originStation?.city ?? 'Origin';
        const dest = r.destinationStation?.city ?? 'Dest';
        return `${idx + 1}. ${origin} -> ${dest} (${decimalToNumber(r.officialFare)} ETB)`;
      });
      return makeUssdResponse(
        input.sessionId,
        'CON',
        `${t.chooseRoute}\n${routeLines.join('\n')}`,
        lang,
      );
    }

    const routeIndex = Number(driverTokens[1]) - 1;
    const chosenRoute = routes[routeIndex];
    if (!chosenRoute) {
      return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
    }

    if (driverTokens.length === 2) {
      return makeUssdResponse(input.sessionId, 'CON', t.chooseDepartureSlot, lang);
    }

    const depDate = computeSlotDate(driverTokens[2]);
    if (!depDate) {
      return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
    }

    const vehicles = await getDriverVehicles(driver.id);
    const depTs = depDate.getTime();
    const validVehicle =
      vehicles.find((v) => v.isPermitValid && new Date(v.permitExpiry).getTime() > depTs) ??
      vehicles.find((v) => v.isPermitValid);
    if (!validVehicle) {
      return makeUssdResponse(
        input.sessionId,
        'END',
        'No vehicle with a valid operating permit found for trip announcement.',
        lang,
      );
    }

    try {
      const announced = await announceDriverTrip(driver.id, {
        routeId: chosenRoute.id,
        vehicleId: validVehicle.id,
        plannedDeparture: depDate.toISOString(),
        offeredSeats: validVehicle.seatCapacity,
        channel: 'USSD',
      });

      const smsBody = formatDriverTripAnnouncedSms({
        lang,
        origin: announced.origin,
        destination: announced.destination,
        plateNo: announced.plateNo,
        plannedDeparture: announced.plannedDeparture,
        fareEtb: announced.officialFareEtb,
      });

      await sendSms({
        to: driver.phone,
        message: smsBody,
        lang,
        metadata: { tripId: announced.id, channel: 'USSD' },
      });

      return makeUssdResponse(
        input.sessionId,
        'END',
        `Trip announced across Web, Mobile & *842#!\n${announced.origin} -> ${announced.destination}\nCoach: ${announced.plateNo}\nFare: ${announced.officialFareEtb} ETB\nSMS receipt sent.`,
        lang,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to announce trip';
      return makeUssdResponse(input.sessionId, 'END', msg, lang);
    }
  }

  // 3. My Trips & APR Status
  if (action === '3') {
    const trips = await listDriverTrips(driver.id, {});
    if (trips.length === 0) {
      return makeUssdResponse(input.sessionId, 'END', t.noActiveTrips, lang);
    }
    const lines = trips.slice(0, 4).map((trip, idx) => {
      const apr = trip.approvalCode ? ` [${trip.approvalCode}]` : '';
      return `${idx + 1}. ${trip.origin}->${trip.destination} | ${trip.status}${apr} (${trip.bookedSeats}/${trip.capacity})`;
    });
    return makeUssdResponse(input.sessionId, 'END', lines.join('\n'), lang);
  }

  // 4. Report Delay / Cancel
  if (action === '4') {
    const trips = (await listDriverTrips(driver.id, {})).filter((item) =>
      ['Announced', 'Boarding', 'Approved', 'Delayed'].includes(item.status),
    );
    if (trips.length === 0) {
      return makeUssdResponse(input.sessionId, 'END', t.noActiveTrips, lang);
    }

    if (driverTokens.length === 1) {
      const lines = trips.slice(0, 5).map((item, idx) => {
        const displayDep = item.estimatedDeparture ?? item.plannedDeparture;
        return `${idx + 1}. ${item.origin}->${item.destination} (${formatDepartureShort(displayDep)})`;
      });
      return makeUssdResponse(
        input.sessionId,
        'CON',
        `${t.chooseTrip}\n${lines.join('\n')}`,
        lang,
      );
    }

    const tripIndex = Number(driverTokens[1]) - 1;
    const chosenTrip = trips[tripIndex];
    if (!chosenTrip) {
      return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
    }

    if (driverTokens.length === 2) {
      return makeUssdResponse(input.sessionId, 'CON', t.chooseDelayOrCancel, lang);
    }

    const updateChoice = driverTokens[2];
    if (updateChoice !== '1' && updateChoice !== '2') {
      return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
    }

    try {
      const result = await reportDriverTripDelayOrCancel(driver.id, chosenTrip.id, {
        status: updateChoice === '1' ? 'Delayed' : 'Cancelled',
        reason:
          updateChoice === '1'
            ? 'Traffic / Highway delay reported via *842#'
            : 'Cancelled by driver via *842#',
        ...(updateChoice === '1' ? { delayMinutes: 30 } : {}),
        channel: 'USSD',
      });

      if (updateChoice === '1' && result.estimatedDeparture) {
        return makeUssdResponse(
          input.sessionId,
          'END',
          `Trip updated: ${result.status} (+${result.totalDelayMinutes}m total).\nNew departure: ${formatDepartureShort(result.estimatedDeparture)}.\nBooked passengers notified via SMS (${result.notificationsSent} sent).`,
          lang,
        );
      }

      return makeUssdResponse(
        input.sessionId,
        'END',
        `Trip updated: ${result.status}.\nBooked passengers notified via SMS (${result.notificationsSent} sent).`,
        lang,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update trip';
      return makeUssdResponse(input.sessionId, 'END', msg, lang);
    }
  }

  return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
}
