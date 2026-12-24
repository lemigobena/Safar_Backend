import crypto from 'node:crypto';
import { db } from '../config/db.js';
import type { Models } from '../generated/prisma/contract.d.js';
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
import { AppError, decimalToNumber, normalizeEthiopianPhone } from '../utils/response.js';
import { runWithUssdIdempotency } from '../utils/ussdIdempotency.js';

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

type TripStatus = Models.public_Trip['status'];

interface UssdErrorMessages {
  LICENSE_EXPIRED: string;
  LICENSE_EXPIRES_BEFORE_DEPARTURE: string;
  PERMIT_EXPIRED: string;
  PERMIT_EXPIRES_BEFORE_DEPARTURE: string;
  TRIP_OVERLAP: (route?: string, startTimeEat?: string) => string;
  INVALID_TRIP_STATE: string;
  ROUTE_NOT_FOUND: string;
  DRIVER_INACTIVE: string;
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
  more: string;
  unknownOrigin: string;
  unknownDestination: string;
  noValidVehicle: string;
  genericError: string;
  demandHeading: (date: string) => string;
  demandLine: (
    num: number,
    label: string,
    outWaiting: number,
    retWaiting: number,
    fareEtb: number,
  ) => string;
  routeLine: (num: number, origin: string, dest: string, fareEtb: number) => string;
  tripAnnounced: (params: {
    origin: string;
    destination: string;
    plateNo: string;
    fareEtb: number;
    smsSent: boolean;
  }) => string;
  tripStatuses: Record<TripStatus, string>;
  tripDelayed: (params: {
    status: TripStatus;
    totalDelayMinutes: number;
    newDeparture: string;
    notificationsSent: number;
  }) => string;
  tripCancelled: (params: { status: TripStatus; notificationsSent: number }) => string;
  errors: UssdErrorMessages;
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
    chooseDepartureSlot:
      'Select departure window:\n1. In 2 hours\n2. In 4 hours\n3. Tomorrow 08:00 EAT',
    chooseTrip: 'Select trip to update:',
    chooseDelayOrCancel: 'Update trip:\n1. Report Delay (+30m)\n2. Cancel Trip',
    passengerWebHint: 'Passenger booking via *842# is handled by the Passenger gateway module.',
    more: 'More',
    unknownOrigin: 'Origin',
    unknownDestination: 'Dest',
    noValidVehicle: 'No vehicle with a valid operating permit found for trip announcement.',
    genericError: 'Your request could not be completed. Please try again.',
    demandHeading: (date) => `Demand (${date}):`,
    demandLine: (num, label, outWaiting, retWaiting, fareEtb) =>
      `${num}. ${label}: Out ${outWaiting} | Ret ${retWaiting} (${fareEtb} ETB)`,
    routeLine: (num, origin, dest, fareEtb) => `${num}. ${origin} -> ${dest} (${fareEtb} ETB)`,
    tripAnnounced: ({ origin, destination, plateNo, fareEtb, smsSent }) =>
      `Trip announced across Web, Mobile & *842#!\n${origin} -> ${destination}\nCoach: ${plateNo}\nFare: ${fareEtb} ETB\n${
        smsSent ? 'SMS receipt sent.' : 'SMS confirmation unavailable.'
      }`,
    tripStatuses: {
      Announced: 'Announced',
      Boarding: 'Boarding',
      Approved: 'Approved',
      Departed: 'Departed',
      Arrived: 'Arrived',
      Delayed: 'Delayed',
      Rejected: 'Rejected',
      Cancelled: 'Cancelled',
    },
    tripDelayed: ({ status, totalDelayMinutes, newDeparture, notificationsSent }) =>
      `Trip updated: ${USSD_STRINGS.EN.tripStatuses[status] ?? status} (+${totalDelayMinutes}m total).\nNew departure: ${newDeparture}.\nBooked passengers notified via SMS (${notificationsSent} sent).`,
    tripCancelled: ({ status, notificationsSent }) =>
      `Trip updated: ${USSD_STRINGS.EN.tripStatuses[status] ?? status}.\nBooked passengers notified via SMS (${notificationsSent} sent).`,
    errors: {
      LICENSE_EXPIRED:
        'Driving license has expired. Renew via Station Operator before announcing a trip.',
      LICENSE_EXPIRES_BEFORE_DEPARTURE:
        'Driving license expires before the planned departure. Renew via Station Operator before announcing a trip.',
      PERMIT_EXPIRED:
        'Vehicle operating permit has expired. Renew via Station Operator before announcing a trip.',
      PERMIT_EXPIRES_BEFORE_DEPARTURE:
        'Vehicle operating permit expires before the planned departure. Renew via Station Operator before announcing a trip.',
      TRIP_OVERLAP: (route, startTimeEat) =>
        route && startTimeEat
          ? `Trip overlaps with an existing ${route} trip starting at ${startTimeEat}.`
          : 'Trip overlaps with another active trip.',
      INVALID_TRIP_STATE: 'This trip cannot be updated in its current state.',
      ROUTE_NOT_FOUND: 'Selected route was not found or is inactive.',
      DRIVER_INACTIVE: 'Driver account is inactive. Visit a Station Operator for assistance.',
    },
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
    chooseDepartureSlot:
      'የመነሻ ሰዓት ይምረጡ:\n1. ከ2 ሰዓት በኋላ\n2. ከ4 ሰዓት በኋላ\n3. ነገ 08:00 EAT',
    chooseTrip: 'ለማዘመን ጉዞ ይምረጡ:',
    chooseDelayOrCancel: 'ጉዞ አዘምን:\n1. መዘግየት (+30 ደቂቃ)\n2. ጉዞ ሰርዝ',
    passengerWebHint: 'የመንገደኞች ምናሌ በተሳፋሪ አገልግሎት በኩል ይሰራል።',
    more: 'ተጨማሪ',
    unknownOrigin: 'መነሻ',
    unknownDestination: 'መድረሻ',
    noValidVehicle: 'ለጉዞ ማሳወቂያ የሚሆን ህጋዊ የስራ ፈቃድ ያለው ተሽከርካሪ አልተገኘም።',
    genericError: 'ጥያቄዎን ማጠናቀቅ አልተቻለም። እባክዎ እንደገና ይሞክሩ።',
    demandHeading: (date) => `ፍላጎት (${date}):`,
    demandLine: (num, label, outWaiting, retWaiting, fareEtb) =>
      `${num}. ${label}: መውጫ ${outWaiting} | መመለሻ ${retWaiting} (${fareEtb} ብር)`,
    routeLine: (num, origin, dest, fareEtb) => `${num}. ${origin} -> ${dest} (${fareEtb} ብር)`,
    tripAnnounced: ({ origin, destination, plateNo, fareEtb, smsSent }) =>
      `ጉዞው በድር፣ በሞባይል እና በ*842# ታውቋል!\n${origin} -> ${destination}\nተሽከርካሪ: ${plateNo}\nታሪፍ: ${fareEtb} ብር\n${
        smsSent ? 'የኤስኤምኤስ ደረሰኝ ተልኳል።' : 'የኤስኤምኤስ ማረጋገጫ መላክ አልተቻለም።'
      }`,
    tripStatuses: {
      Announced: 'ታውቋል',
      Boarding: 'በመሳፈር ላይ',
      Approved: 'ጸድቋል',
      Departed: 'ተነስቷል',
      Arrived: 'ደርሷል',
      Delayed: 'ዘግይቷል',
      Rejected: 'ውድቅ ተደርጓል',
      Cancelled: 'ተሰርዟል',
    },
    tripDelayed: ({ status, totalDelayMinutes, newDeparture, notificationsSent }) =>
      `ጉዞው ተዘምኗል: ${USSD_STRINGS.AM.tripStatuses[status] ?? status} (በጠቅላላው +${totalDelayMinutes} ደቂቃ)።\nአዲሱ መነሻ ሰዓት: ${newDeparture}።\nትኬት የያዙ መንገደኞች በኤስኤምኤስ እንዲያውቁ ተደርጓል (${notificationsSent} ተልኳል)።`,
    tripCancelled: ({ status, notificationsSent }) =>
      `ጉዞው ተዘምኗል: ${USSD_STRINGS.AM.tripStatuses[status] ?? status}።\nትኬት የያዙ መንገደኞች በኤስኤምኤስ እንዲያውቁ ተደርጓል (${notificationsSent} ተልኳል)።`,
    errors: {
      LICENSE_EXPIRED:
        'የመንጃ ፈቃድዎ ጊዜው አልፎበታል። ጉዞ ከማሳወቅዎ በፊት በጣቢያ ኦፕሬተር በኩል ያሳድሱ።',
      LICENSE_EXPIRES_BEFORE_DEPARTURE:
        'የመንጃ ፈቃድዎ ከታቀደው የመነሻ ሰዓት በፊት ጊዜው ያልፋል። ጉዞ ከማሳወቅዎ በፊት በጣቢያ ኦፕሬተር በኩል ያሳድሱ።',
      PERMIT_EXPIRED:
        'የተሽከርካሪው የስራ ፈቃድ ጊዜው አልፎበታል። ጉዞ ከማሳወቅዎ በፊት በጣቢያ ኦፕሬተር በኩል ያሳድሱ።',
      PERMIT_EXPIRES_BEFORE_DEPARTURE:
        'የተሽከርካሪው የስራ ፈቃድ ከታቀደው የመነሻ ሰዓት በፊት ጊዜው ያልፋል። ጉዞ ከማሳወቅዎ በፊት በጣቢያ ኦፕሬተር በኩል ያሳድሱ።',
      TRIP_OVERLAP: (route, startTimeEat) =>
        route && startTimeEat
          ? `ይህ ጉዞ በ${startTimeEat} ከሚነሳው ${route} ጉዞ ጋር ይደራረባል።`
          : 'ይህ ጉዞ ከሌላ ንቁ ጉዞ ጋር ይደራረባል።',
      INVALID_TRIP_STATE: 'ይህ ጉዞ አሁን ባለበት ሁኔታ ሊዘመን አይችልም።',
      ROUTE_NOT_FOUND: 'የተመረጠው መስመር አልተገኘም ወይም ንቁ አይደለም።',
      DRIVER_INACTIVE: 'የአሽከርካሪ መለያዎ ንቁ አይደለም። እባክዎ የጣቢያ ኦፕሬተርን ያነጋግሩ።',
    },
  },
  AO: {
    mainMenu:
      'Safar (*842#)\n1. Imala Barbaadi\n2. Tikkeettii Mirkaneessi\n3. Qabannaa Haqi\n4. Baafata Konkolaachisaa',
    driverMenu:
      'Baafata Konkolaachisaa Safar\n1. Fedhii Imaltootaa Ilaali\n2. Imala Beeksisi\n3. Imala Koo & APR\n4. Turtii / Haquu Gabaasi',
    driverNotRegistered:
      "Bilbilli keessan akka konkolaachisaa Safar hin galmoofne. Waraqaa eenyummaatiin buufata dhaqaa.",
    noActiveTrips: 'Imalli hojiirra jiru hin argamne.',
    noRoutes: 'Sararri hojiirra jiru hin argamne.',
    invalidOption: "Filannoo dogoggoraa. Irra deebi'uuf *842# bilbilaa.",
    chooseRoute: 'Sarara beeksisuuf filadhu:',
    chooseDepartureSlot:
      "Yeroo ka'umsaa filadhu:\n1. Sa'aatii 2 booda\n2. Sa'aatii 4 booda\n3. Boru 08:00 EAT",
    chooseTrip: 'Imala fooyyessuuf filadhu:',
    chooseDelayOrCancel: 'Imala fooyyessi:\n1. Turtii (+30m)\n2. Imala Haqi',
    passengerWebHint: 'Tajaajilli imalaa karaa kutaa imalaatiin hojjeta.',
    more: 'Dabalata',
    unknownOrigin: "Ka'umsa",
    unknownDestination: "Ga'umsa",
    noValidVehicle: "Konkolaataan hayyama hojii seera qabeessa qabu kan imala beeksisuuf ta'u hin argamne.",
    genericError: "Gaaffiin keessan xumuramuu hin dandeenye. Maaloo irra deebi'aa yaalaa.",
    demandHeading: (date) => `Fedhii (${date}):`,
    demandLine: (num, label, outWaiting, retWaiting, fareEtb) =>
      `${num}. ${label}: Bahumsaa ${outWaiting} | Deebii ${retWaiting} (${fareEtb} ETB)`,
    routeLine: (num, origin, dest, fareEtb) => `${num}. ${origin} -> ${dest} (${fareEtb} ETB)`,
    tripAnnounced: ({ origin, destination, plateNo, fareEtb, smsSent }) =>
      `Imalli Weebii, Mobaayila fi *842# irratti beeksifameera!\n${origin} -> ${destination}\nKonkolaataa: ${plateNo}\nGatii: ${fareEtb} ETB\n${
        smsSent ? 'Nagaheen SMS ergameera.' : 'Ergaan SMS mirkaneessaa hin ergamne.'
      }`,
    tripStatuses: {
      Announced: 'Beeksifame',
      Boarding: 'Yaabbachaa jira',
      Approved: "Mirkanaa'e",
      Departed: "Ka'eera",
      Arrived: 'Gaheera',
      Delayed: 'Tureera',
      Rejected: 'Kuffifame',
      Cancelled: 'Haqameera',
    },
    tripDelayed: ({ status, totalDelayMinutes, newDeparture, notificationsSent }) =>
      `Imalli fooyya'eera: ${USSD_STRINGS.AO.tripStatuses[status] ?? status} (walumaagalatti +${totalDelayMinutes} daq.).\nYeroo ka'umsaa haaraa: ${newDeparture}.\nImaltoonni tikkeettii qaban SMS dhaan beeksifamaniiru (${notificationsSent} ergameera).`,
    tripCancelled: ({ status, notificationsSent }) =>
      `Imalli fooyya'eera: ${USSD_STRINGS.AO.tripStatuses[status] ?? status}.\nImaltoonni tikkeettii qaban SMS dhaan beeksifamaniiru (${notificationsSent} ergameera).`,
    errors: {
      LICENSE_EXPIRED:
        'Hayyamni konkolaachisummaa keessan yeroon isaa darbeera. Imala beeksisuun dura hojjetaa buufataan haaromsaa.',
      LICENSE_EXPIRES_BEFORE_DEPARTURE:
        "Hayyamni konkolaachisummaa keessan yeroo ka'umsaa karoorfame dura yeroon isaa ni darba. Imala beeksisuun dura hojjetaa buufataan haaromsaa.",
      PERMIT_EXPIRED:
        'Hayyamni hojii konkolaataa yeroon isaa darbeera. Imala beeksisuun dura hojjetaa buufataan haaromsaa.',
      PERMIT_EXPIRES_BEFORE_DEPARTURE:
        "Hayyamni hojii konkolaataa yeroo ka'umsaa karoorfame dura yeroon isaa ni darba. Imala beeksisuun dura hojjetaa buufataan haaromsaa.",
      TRIP_OVERLAP: (route, startTimeEat) =>
        route && startTimeEat
          ? `Imalli kun imala ${route} sa'aatii ${startTimeEat} irratti ka'u waliin walirra bu'a.`
          : "Imalli kun imala hojiirra jiru biraa waliin walirra bu'a.",
      INVALID_TRIP_STATE: "Imalli kun haala amma irra jirutti fooyya'uu hin danda'u.",
      ROUTE_NOT_FOUND: 'Sararri filatame hin argamne yookiin hojiirra hin jiru.',
      DRIVER_INACTIVE:
        'Herregni konkolaachisaa keessan hojiirra hin jiru. Gargaarsaaf hojjetaa buufataa dubbisaa.',
    },
  },
};

const USSD_PAGE_SIZE = 5;
const PLAIN_POSITIVE_INT_REGEX = /^[1-9]\d*$/;

function comparePlainText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function redactPhoneNumbers(text: string): string {
  return text.replace(/\+?\d[\d\s()-]{6,}\d/g, '[redacted]');
}

function logUssdError(context: string, sessionId: string, serviceCode: string, err: unknown): void {
  const rawMessage = err instanceof Error ? err.message : String(err);
  console.error(`[UssdAdapter] ${context}`, {
    sessionId,
    serviceCode,
    error: redactPhoneNumbers(rawMessage),
  });
}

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

type PagedSelectionResult<T> =
  | { kind: 'prompt'; response: string }
  | { kind: 'invalid' }
  | { kind: 'selected'; item: T; remainingTokens: string[] };

function paginateMenuSelection<T>(params: {
  items: readonly T[];
  tokens: readonly string[];
  prompt: string;
  moreLabel: string;
  formatItem: (item: T, displayNumber: number) => string;
  pageSize?: number;
}): PagedSelectionResult<T> {
  const { items, tokens, prompt, moreLabel, formatItem, pageSize = USSD_PAGE_SIZE } = params;
  let page = 0;
  let cursor = 0;

  while (cursor < tokens.length) {
    const token = tokens[cursor];
    const startIndex = page * pageSize;
    const endIndex = Math.min(startIndex + pageSize, items.length);
    const hasMore = endIndex < items.length;

    if (token === '0') {
      if (!hasMore) {
        return { kind: 'invalid' };
      }
      page += 1;
      cursor += 1;
      continue;
    }

    if (token === undefined || !PLAIN_POSITIVE_INT_REGEX.test(token)) {
      return { kind: 'invalid' };
    }

    const choiceNumber = Number(token);
    if (!Number.isSafeInteger(choiceNumber)) {
      return { kind: 'invalid' };
    }

    const itemIndex = choiceNumber - 1;
    if (itemIndex < startIndex || itemIndex >= endIndex) {
      return { kind: 'invalid' };
    }

    const chosenItem = items[itemIndex];
    if (chosenItem === undefined) {
      return { kind: 'invalid' };
    }

    return {
      kind: 'selected',
      item: chosenItem,
      remainingTokens: tokens.slice(cursor + 1),
    };
  }

  const startIndex = page * pageSize;
  const endIndex = Math.min(startIndex + pageSize, items.length);
  const lines = items
    .slice(startIndex, endIndex)
    .map((item, idx) => formatItem(item, startIndex + idx + 1));

  if (endIndex < items.length) {
    lines.push(`0. ${moreLabel}`);
  }

  return {
    kind: 'prompt',
    response: `${prompt}\n${lines.join('\n')}`,
  };
}

export function translateKnownUssdError(err: unknown, lang: LanguageCode): string | null {
  if (!(err instanceof AppError)) return null;
  const t = USSD_STRINGS[lang];
  switch (err.code) {
    case 'LICENSE_EXPIRED':
    case 'LICENSE_EXPIRES_BEFORE_DEPARTURE':
    case 'PERMIT_EXPIRED':
    case 'PERMIT_EXPIRES_BEFORE_DEPARTURE':
    case 'INVALID_TRIP_STATE':
    case 'ROUTE_NOT_FOUND':
    case 'DRIVER_INACTIVE':
      return t.errors[err.code];
    case 'TRIP_OVERLAP': {
      const details =
        typeof err.details === 'object' && err.details !== null
          ? (err.details as Record<string, unknown>)
          : null;
      const route = typeof details?.['route'] === 'string' ? details['route'] : undefined;
      const startTimeEat =
        typeof details?.['startTimeEat'] === 'string' ? details['startTimeEat'] : undefined;
      return t.errors.TRIP_OVERLAP(route, startTimeEat);
    }
    default:
      return null;
  }
}

class UnexpectedUssdError extends Error {
  public readonly lang: LanguageCode;
  public readonly causeError: unknown;

  constructor(lang: LanguageCode, causeError: unknown) {
    super('Unexpected USSD error');
    this.lang = lang;
    this.causeError = causeError;
  }
}

function isMutatingUssdRequest(serviceCode: string, rawText: string): boolean {
  if (rawText === '') return false;
  const parts = rawText.split('*');
  const isDirectDriverShortcut = serviceCode === '*842*4#';

  let menuTokens: string[];
  if (isDirectDriverShortcut) {
    menuTokens = ['4', ...parts];
  } else {
    if (!resolveLanguageChoice(parts[0])) return false;
    menuTokens = parts.slice(1);
  }

  if (menuTokens[0] !== '4') return false;
  const driverTokens = menuTokens.slice(1);
  if (driverTokens.length < 3) return false;

  const action = driverTokens[0];
  if (action !== '2' && action !== '4') return false;

  const subTokens = driverTokens.slice(1);
  let i = 0;
  while (i < subTokens.length && subTokens[i] === '0') {
    i += 1;
  }

  const entryToken = subTokens[i];
  if (entryToken === undefined || !PLAIN_POSITIVE_INT_REGEX.test(entryToken)) {
    return false;
  }
  if (i + 2 !== subTokens.length) {
    return false;
  }

  const finalChoice = subTokens[i + 1];
  if (action === '2') {
    return finalChoice === '1' || finalChoice === '2' || finalChoice === '3';
  }
  return finalChoice === '1' || finalChoice === '2';
}

async function executeUssdRequest(
  input: UssdRequestInput,
  normalizedPhone: string,
  serviceCode: string,
  rawText: string,
): Promise<UssdResponsePayload> {
  const isDirectDriverShortcut = serviceCode === '*842*4#';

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
  let driverLookup: Awaited<ReturnType<typeof db.orm.public.Driver.first>> | undefined;

  if (isDirectDriverShortcut) {
    driverLookup = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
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

  try {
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

    const driver = isDirectDriverShortcut
      ? driverLookup
      : await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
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
      if (driverTokens.length > 1) {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }
      const demand = await getDriverDemand({});
      if (demand.corridors.length === 0) {
        return makeUssdResponse(input.sessionId, 'END', t.noRoutes, lang);
      }
      const lines = demand.corridors
        .slice(0, 4)
        .map((c, idx) =>
          t.demandLine(
            idx + 1,
            c.label,
            c.outbound.totalWaiting,
            c.returnDirection.totalWaiting,
            c.officialFareEtb,
          ),
        );
      return makeUssdResponse(
        input.sessionId,
        'END',
        `${t.demandHeading(demand.date)}\n${lines.join('\n')}`,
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

      routes.sort((a, b) => {
        const originCmp = comparePlainText(
          a.originStation?.city ?? '',
          b.originStation?.city ?? '',
        );
        if (originCmp !== 0) return originCmp;
        const destCmp = comparePlainText(
          a.destinationStation?.city ?? '',
          b.destinationStation?.city ?? '',
        );
        if (destCmp !== 0) return destCmp;
        return comparePlainText(a.id, b.id);
      });

      const routeSelection = paginateMenuSelection({
        items: routes,
        tokens: driverTokens.slice(1),
        prompt: t.chooseRoute,
        moreLabel: t.more,
        formatItem: (r, num) =>
          t.routeLine(
            num,
            r.originStation?.city ?? t.unknownOrigin,
            r.destinationStation?.city ?? t.unknownDestination,
            decimalToNumber(r.officialFare),
          ),
      });

      if (routeSelection.kind === 'prompt') {
        return makeUssdResponse(input.sessionId, 'CON', routeSelection.response, lang);
      }
      if (routeSelection.kind === 'invalid') {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }

      const { item: chosenRoute, remainingTokens } = routeSelection;
      if (remainingTokens.length === 0) {
        return makeUssdResponse(input.sessionId, 'CON', t.chooseDepartureSlot, lang);
      }
      if (remainingTokens.length > 1) {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }

      const depDate = computeSlotDate(remainingTokens[0]);
      if (!depDate) {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }

      const vehicles = await getDriverVehicles(driver.id);
      const depTs = depDate.getTime();
      const validVehicle =
        vehicles.find((v) => v.isPermitValid && new Date(v.permitExpiry).getTime() > depTs) ??
        vehicles.find((v) => v.isPermitValid);
      if (!validVehicle) {
        return makeUssdResponse(input.sessionId, 'END', t.noValidVehicle, lang);
      }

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

      let smsSent = false;
      try {
        await sendSms({
          to: driver.phone,
          message: smsBody,
          lang,
          metadata: { tripId: announced.id, channel: 'USSD' },
        });
        smsSent = true;
      } catch (smsErr) {
        logUssdError('Failed to send trip announcement SMS', input.sessionId, serviceCode, smsErr);
      }

      return makeUssdResponse(
        input.sessionId,
        'END',
        t.tripAnnounced({
          origin: announced.origin,
          destination: announced.destination,
          plateNo: announced.plateNo,
          fareEtb: announced.officialFareEtb,
          smsSent,
        }),
        lang,
      );
    }

    // 3. My Trips & APR Status
    if (action === '3') {
      if (driverTokens.length > 1) {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }
      const trips = await listDriverTrips(driver.id, {});
      if (trips.length === 0) {
        return makeUssdResponse(input.sessionId, 'END', t.noActiveTrips, lang);
      }
      const lines = trips.slice(0, 4).map((trip, idx) => {
        const apr = trip.approvalCode ? ` [${trip.approvalCode}]` : '';
        const statusLabel = t.tripStatuses[trip.status as TripStatus] ?? trip.status;
        return `${idx + 1}. ${trip.origin}->${trip.destination} | ${statusLabel}${apr} (${trip.bookedSeats}/${trip.capacity})`;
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

      trips.sort((a, b) => {
        const depDiff =
          new Date(a.plannedDeparture).getTime() - new Date(b.plannedDeparture).getTime();
        if (depDiff !== 0) return depDiff;
        return comparePlainText(a.id, b.id);
      });

      const tripSelection = paginateMenuSelection({
        items: trips,
        tokens: driverTokens.slice(1),
        prompt: t.chooseTrip,
        moreLabel: t.more,
        formatItem: (item, num) => {
          const displayDep = item.estimatedDeparture ?? item.plannedDeparture;
          return `${num}. ${item.origin}->${item.destination} (${formatDepartureShort(displayDep)})`;
        },
      });

      if (tripSelection.kind === 'prompt') {
        return makeUssdResponse(input.sessionId, 'CON', tripSelection.response, lang);
      }
      if (tripSelection.kind === 'invalid') {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }

      const { item: chosenTrip, remainingTokens } = tripSelection;
      if (remainingTokens.length === 0) {
        return makeUssdResponse(input.sessionId, 'CON', t.chooseDelayOrCancel, lang);
      }
      if (remainingTokens.length > 1) {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }

      const updateChoice = remainingTokens[0];
      if (updateChoice !== '1' && updateChoice !== '2') {
        return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
      }

      const result = await reportDriverTripDelayOrCancel(driver.id, chosenTrip.id, {
        status: updateChoice === '1' ? 'Delayed' : 'Cancelled',
        reason:
          updateChoice === '1'
            ? 'Traffic / Highway delay reported via *842#'
            : 'Cancelled by driver via *842#',
        ...(updateChoice === '1' ? { delayMinutes: 30 } : {}),
        channel: 'USSD',
      });

      const status = result.status as TripStatus;
      if (updateChoice === '1' && result.estimatedDeparture) {
        return makeUssdResponse(
          input.sessionId,
          'END',
          t.tripDelayed({
            status,
            totalDelayMinutes: result.totalDelayMinutes,
            newDeparture: formatDepartureShort(result.estimatedDeparture),
            notificationsSent: result.notificationsSent,
          }),
          lang,
        );
      }

      return makeUssdResponse(
        input.sessionId,
        'END',
        t.tripCancelled({
          status,
          notificationsSent: result.notificationsSent,
        }),
        lang,
      );
    }

    return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
  } catch (err) {
    const translated = translateKnownUssdError(err, lang);
    if (translated !== null) {
      return makeUssdResponse(input.sessionId, 'END', translated, lang);
    }
    throw new UnexpectedUssdError(lang, err);
  }
}

export async function handleUssdRequest(input: UssdRequestInput): Promise<UssdResponsePayload> {
  const normalizedPhone = normalizeEthiopianPhone(input.phoneNumber);
  const serviceCode = input.serviceCode.trim();
  const rawText = input.text;

  const run = () => executeUssdRequest(input, normalizedPhone, serviceCode, rawText);

  try {
    if (isMutatingUssdRequest(serviceCode, rawText)) {
      return await runWithUssdIdempotency(
        {
          normalizedPhone,
          sessionId: input.sessionId,
          serviceCode,
          text: rawText,
        },
        run,
      );
    }
    return await run();
  } catch (err) {
    const lang = err instanceof UnexpectedUssdError ? err.lang : 'EN';
    const cause = err instanceof UnexpectedUssdError ? err.causeError : err;
    logUssdError('Unexpected USSD error', input.sessionId, serviceCode, cause);
    return makeUssdResponse(input.sessionId, 'END', USSD_STRINGS[lang].genericError, lang);
  }
}
