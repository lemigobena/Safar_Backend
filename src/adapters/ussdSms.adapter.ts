import { db } from '../config/db.js';
import { publishReservationChanged, publishTripChanged } from '../realtime/liveEvents.js';
import { env } from '../config/env.js';
import { logAudit } from '../modules/audit/audit.service.js';
import {
  BOOKABLE_TRIP_STATUSES,
  holdSeatCore,
  isReservationLockExpired,
} from '../modules/reservations/reservations.service.js';
import { decimalToNumber } from '../utils/response.js';
import { getRecentSimulatedSms, sendSms, type DispatchedSms } from './sms.js';
import type { LanguageCode } from '../utils/jwt.js';
import { normalizeEthiopianPhone } from '../utils/response.js';
import { runWithUssdIdempotency } from '../utils/ussdIdempotency.js';
import { runDriverMenu } from './ussdDriverMenu.js';
import {
  parseChoice,
  UssdBack,
  UssdPrompt,
  UssdRetry,
  UssdSteps,
  UssdTooManyErrors,
} from './ussdSteps.js';
import {
  LANG_MENU_PROMPT,
  makeUssdResponse,
  translateKnownUssdError,
  USSD_STRINGS,
  type UssdRequestInput,
  type UssdResponsePayload,
  ussdStepTexts,
} from './ussdTexts.js';

export {
  clearRecentSimulatedSms,
  type DispatchedSms,
  type DriverTripAlertSmsParams,
  formatDriverTripAlertSms,
  formatDriverTripAnnouncedSms,
  getRecentSimulatedSms,
  sendSms,
  type SendSmsParams,
  setSmsSenderOverride,
  translateDriverTripAlertReason,
} from './sms.js';
export {
  translateKnownUssdError,
  type UssdRequestInput,
  type UssdResponsePayload,
} from './ussdTexts.js';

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

function resolveLanguageChoice(token: string): LanguageCode | null {
  if (token === '1') return 'EN';
  if (token === '2') return 'AM';
  if (token === '3') return 'AO';
  return null;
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

async function executeUssdRequest(
  input: UssdRequestInput,
  normalizedPhone: string,
  serviceCode: string,
  rawText: string,
): Promise<UssdResponsePayload> {
  let parts: readonly string[] = rawText === '' ? [] : rawText.split('*');
  while (true) {
    try {
      return await replayUssdSession(input, normalizedPhone, serviceCode, parts);
    } catch (err) {
      const cause = err instanceof UnexpectedUssdError ? err.causeError : err;
      // Each Back removes at least its own key, so this always ends.
      if (!(cause instanceof UssdBack)) throw err;
      parts = cause.apply(parts);
    }
  }
}

async function replayUssdSession(
  input: UssdRequestInput,
  normalizedPhone: string,
  serviceCode: string,
  parts: readonly string[],
): Promise<UssdResponsePayload> {
  const isDirectDriverShortcut = serviceCode === '*842*4#';

  if (isDirectDriverShortcut) {
    let lang: LanguageCode = 'EN';
    try {
      const driver = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
      lang = driver?.preferredLang ?? 'EN';
      const t = USSD_STRINGS[lang];

      if (!driver || !driver.isActive) {
        return makeUssdResponse(input.sessionId, 'END', t.driverNotRegistered, lang);
      }

      return await runDriverMenu({
        driver,
        tokens: parts,
        lang,
        t,
        sessionId: input.sessionId,
        now: new Date(),
      });
    } catch (err) {
      const translated = translateKnownUssdError(err, lang);
      if (translated !== null) {
        return makeUssdResponse(input.sessionId, 'END', translated, lang);
      }
      throw new UnexpectedUssdError(lang, err);
    }
  }

  const langSteps = new UssdSteps(parts, { wrongChoice: USSD_STRINGS.EN.wrongChoice });
  let lang: LanguageCode;
  try {
    lang = langSteps.ask(
      LANG_MENU_PROMPT,
      (token) => resolveLanguageChoice(token) ?? new UssdRetry(),
    );
  } catch (err) {
    if (err instanceof UssdPrompt) {
      return makeUssdResponse(input.sessionId, 'CON', err.response, 'EN');
    }
    if (err instanceof UssdTooManyErrors) {
      return makeUssdResponse(input.sessionId, 'END', USSD_STRINGS.EN.invalidOption, 'EN');
    }
    throw new UnexpectedUssdError('EN', err);
  }

  const t = USSD_STRINGS[lang];
  const menuSteps = langSteps.continueWith(ussdStepTexts(t));

  try {
    const mainSelection = menuSteps.ask(t.mainMenu, parseChoice(4));
    if (mainSelection !== 4) {
      return await handlePassengerUssdRequest({
        ...input,
        text: parts.join('*'),
      });
    }

    const driver = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
    if (!driver || !driver.isActive) {
      return makeUssdResponse(input.sessionId, 'END', t.driverNotRegistered, lang);
    }

    return await runDriverMenu({
      driver,
      tokens: menuSteps,
      lang,
      t,
      sessionId: input.sessionId,
      now: new Date(),
    });
  } catch (err) {
    if (err instanceof UssdPrompt) {
      return makeUssdResponse(input.sessionId, 'CON', err.response, lang);
    }
    if (err instanceof UssdTooManyErrors) {
      return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
    }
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
    if (rawText !== '') {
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

export type UssdRequest = UssdRequestInput;
export type UssdResponse = UssdResponsePayload;

// ============================================================================
// Passenger SMS Receipts, *842# Flow & Gateway Health
// ============================================================================

export interface TicketReceiptSmsParams {
  lang: LanguageCode;
  kind: 'CONFIRMED' | 'HELD';
  bookingCode: string;
  origin: string;
  destination: string;
  plannedDeparture: Date | string;
  seatNo: number;
  amountEtb: number;
  plateNo?: string;
  lockedUntil?: Date | string | null;
}

function formatDepartureShort(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

export function formatTicketReceiptSms(params: TicketReceiptSmsParams): string {
  const dep = formatDepartureShort(params.plannedDeparture);
  const plateSuffix = params.plateNo ? ` (${params.plateNo})` : '';

  if (params.kind === 'HELD') {
    const ttlMinutes = env.SEAT_LOCK_TTL_MINUTES;
    switch (params.lang) {
      case 'AM':
        return `ሳፋር (*842#): መቀመጫ ተይዟል። ኮድ: ${params.bookingCode} | ${params.origin} -> ${params.destination} | ቀን: ${dep} | መቀመጫ: ${params.seatNo} | ዋጋ: ${params.amountEtb} ብር። እባክዎ በ${ttlMinutes} ደቂቃ ውስጥ በቴሌብር/CBE ብር ይክፈሉ።`;
      case 'AO':
        return `Safar (*842#): Teessoon qabameera. Koodii: ${params.bookingCode} | ${params.origin} -> ${params.destination} | Yeroo: ${dep} | Teessoo: ${params.seatNo} | Gatii: ${params.amountEtb} ETB. Daqiiqaa ${ttlMinutes} keessatti Telebirr/CBE Birr tiin kaffalaa.`;
      case 'EN':
      default:
        return `Safar (*842#): Seat held for ${ttlMinutes}m. Code: ${params.bookingCode} | ${params.origin} -> ${params.destination} | Dep: ${dep} | Seat: ${params.seatNo} | Fare: ${params.amountEtb} ETB. Pay via Telebirr/CBE Birr before expiry.`;
    }
  }

  switch (params.lang) {
    case 'AM':
      return `ሳፋር: ቲኬትዎ ተረጋግጧል! ኮድ: ${params.bookingCode} | ${params.origin} -> ${params.destination}${plateSuffix} | ቀን: ${dep} | መቀመጫ: ${params.seatNo} | የተከፈለ: ${params.amountEtb} ብር። መልካም ጉዞ!`;
    case 'AO':
      return `Safar: Tikeetiin keessan mirkanaa'eera! Koodii: ${params.bookingCode} | ${params.origin} -> ${params.destination}${plateSuffix} | Yeroo: ${dep} | Teessoo: ${params.seatNo} | Kaffaltii: ${params.amountEtb} ETB. Imala gaarii!`;
    case 'EN':
    default:
      return `Safar: Ticket confirmed! Code: ${params.bookingCode} | ${params.origin} -> ${params.destination}${plateSuffix} | Dep: ${dep} | Seat: ${params.seatNo} | Paid: ${params.amountEtb} ETB. Safe travels!`;
  }
}

export async function sendTicketReceiptSms(params: {
  to: string;
  receipt: TicketReceiptSmsParams;
}): Promise<DispatchedSms> {
  const message = formatTicketReceiptSms(params.receipt);
  return sendSms({
    to: params.to,
    lang: params.receipt.lang,
    message,
    metadata: {
      bookingCode: params.receipt.bookingCode,
      kind: params.receipt.kind,
    },
  });
}

const PASSENGER_USSD_STRINGS: Record<
  LanguageCode,
  {
    mainMenu: string;
    selectRoute: string;
    noRoutes: string;
    selectTrip: string;
    noTrips: string;
    invalidChoice: string;
    enterBookingCodeCheck: string;
    enterBookingCodeCancel: string;
    bookingNotFound: string;
    bookingAlreadyConfirmed: string;
    bookingExpired: string;
    bookingAlreadyCancelled: string;
    soldOut: string;
    tripUnavailable: string;
    holdConfirmed: (args: {
      bookingCode: string;
      origin: string;
      destination: string;
      seatNo: number;
      fareEtb: number;
      ttlMinutes: number;
    }) => string;
    bookingStatus: (args: {
      bookingCode: string;
      status: string;
      origin: string;
      destination: string;
      seatNo: number;
      fareEtb: number;
    }) => string;
    holdCancelled: (bookingCode: string) => string;
  }
> = {
  EN: {
    mainMenu: 'Safar (*842#)\n1. Search & Book Trip\n2. Check Booking\n3. Cancel Seat Hold',
    selectRoute: 'Select route:',
    noRoutes: 'No active routes are available right now.',
    selectTrip: 'Select departure:',
    noTrips: 'No upcoming trips found for this route.',
    invalidChoice: 'Invalid selection. Please dial *842# again.',
    enterBookingCodeCheck: 'Enter booking code (e.g. SFR-AB12CD):',
    enterBookingCodeCancel: 'Enter booking code to cancel hold:',
    bookingNotFound: 'Booking not found for this phone number.',
    bookingAlreadyConfirmed: 'Confirmed tickets cannot be cancelled via USSD hold release.',
    bookingExpired: 'This seat hold has already expired.',
    bookingAlreadyCancelled: 'This seat hold was already cancelled.',
    soldOut: 'Sorry, this trip is sold out.',
    tripUnavailable: 'Sorry, this trip is no longer available for booking.',
    holdConfirmed: ({ bookingCode, origin, destination, seatNo, fareEtb, ttlMinutes }) =>
      `Seat held for ${ttlMinutes}m!\nCode: ${bookingCode}\n${origin} -> ${destination}\nSeat: ${seatNo} | Fare: ${fareEtb} ETB\nSMS sent with details.`,
    bookingStatus: ({ bookingCode, status, origin, destination, seatNo, fareEtb }) =>
      `Booking ${bookingCode}\nStatus: ${status}\n${origin} -> ${destination}\nSeat: ${seatNo} | Fare: ${fareEtb} ETB`,
    holdCancelled: (bookingCode) => `Seat hold ${bookingCode} has been released.`,
  },
  AM: {
    mainMenu: 'ሳፋር (*842#)\n1. ጉዞ ፈልግና ያዝ\n2. ትኬት አረጋግጥ\n3. የተያዘ መቀመጫ ሰርዝ',
    selectRoute: 'መስመር ይምረጡ:',
    noRoutes: 'በአሁኑ ጊዜ ክፍት መስመር የለም።',
    selectTrip: 'የመነሻ ሰዓት ይምረጡ:',
    noTrips: 'ለዚህ መስመር የሚመጣ ጉዞ የለም።',
    invalidChoice: 'የተሳሳተ ምርጫ። እባክዎ *842# እንደገና ይደውሉ።',
    enterBookingCodeCheck: 'የቦታ ማስያዣ ኮድ ያስገቡ (ምሳሌ SFR-AB12CD):',
    enterBookingCodeCancel: 'ለመሰረዝ የቦታ ማስያዣ ኮድ ያስገቡ:',
    bookingNotFound: 'ለዚህ ስልክ ቁጥር ትኬት አልተገኘም።',
    bookingAlreadyConfirmed: 'የተረጋገጠ ትኬት በUSSD መሰረዝ አይቻልም።',
    bookingExpired: 'የዚህ መቀመጫ የመያዣ ጊዜ አልቋል።',
    bookingAlreadyCancelled: 'ይህ መቀመጫ ቀድሞ ተሰርዟል።',
    soldOut: 'ይቅርታ፣ ሁሉም መቀመጫዎች ተይዘዋል።',
    tripUnavailable: 'ይቅርታ፣ ይህ ጉዞ ለቦታ ማስያዝ ዝግ ነው።',
    holdConfirmed: ({ bookingCode, origin, destination, seatNo, fareEtb, ttlMinutes }) =>
      `መቀመጫ ለ${ttlMinutes} ደቂቃ ተይዟል!\nኮድ: ${bookingCode}\n${origin} -> ${destination}\nመቀመጫ: ${seatNo} | ዋጋ: ${fareEtb} ብር\nSMS ተልኳል።`,
    bookingStatus: ({ bookingCode, status, origin, destination, seatNo, fareEtb }) =>
      `ቦታ ማስያዣ ${bookingCode}\nሁኔታ: ${status}\n${origin} -> ${destination}\nመቀመጫ: ${seatNo} | ዋጋ: ${fareEtb} ብር`,
    holdCancelled: (bookingCode) => `የመቀመጫ መያዣ ${bookingCode} ተሰርዟል።`,
  },
  AO: {
    mainMenu: 'Safar (*842#)\n1. Imala Barbaadi & Qabadhu\n2. Tikkeettii Mirkaneessi\n3. Qabannaa Teessoo Haqi',
    selectRoute: 'Karaa filadhu:',
    noRoutes: 'Yeroo ammaa karaan banaa hin jiru.',
    selectTrip: 'Yeroo ka\'umsaa filadhu:',
    noTrips: 'Karaa kanaaf imalli dhufu hin argamne.',
    invalidChoice: 'Filannoo dogoggoraa. Maaloo *842# irra deebi\'aa bilbilaa.',
    enterBookingCodeCheck: 'Koodii qabannaa galchaa (fkn SFR-AB12CD):',
    enterBookingCodeCancel: 'Qabannaa haquuf koodii galchaa:',
    bookingNotFound: 'Lakkoofsa bilbilaa kanaaf qabannaan hin argamne.',
    bookingAlreadyConfirmed: 'Tikeetiin mirkanaa\'e USSD tiin haqamuu hin danda\'u.',
    bookingExpired: 'Yeroon qabannaa teessoo kanaa darbeera.',
    bookingAlreadyCancelled: 'Qabannaan kun duraan haqameera.',
    soldOut: 'Dhiifama, teessoon hundi qabameera.',
    tripUnavailable: 'Dhiifama, imalli kun qabannaaf banaa miti.',
    holdConfirmed: ({ bookingCode, origin, destination, seatNo, fareEtb, ttlMinutes }) =>
      `Teessoon daqiiqaa ${ttlMinutes}f qabameera!\nKoodii: ${bookingCode}\n${origin} -> ${destination}\nTeessoo: ${seatNo} | Gatii: ${fareEtb} ETB\nSMS ergameera.`,
    bookingStatus: ({ bookingCode, status, origin, destination, seatNo, fareEtb }) =>
      `Qabannaa ${bookingCode}\nHaala: ${status}\n${origin} -> ${destination}\nTeessoo: ${seatNo} | Gatii: ${fareEtb} ETB`,
    holdCancelled: (bookingCode) => `Qabannaan teessoo ${bookingCode} haqameera.`,
  },
};

function makePassengerUssdResponse(
  sessionId: string,
  type: 'CON' | 'END',
  message: string,
  extra?: { lang?: LanguageCode; bookingCode?: string; smsPreview?: string },
): UssdResponsePayload {
  const base = makeUssdResponse(sessionId, type, message, extra?.lang ?? 'EN');
  return {
    ...base,
    ...(extra?.bookingCode !== undefined ? { bookingCode: extra.bookingCode } : {}),
    ...(extra?.smsPreview !== undefined ? { smsPreview: extra.smsPreview } : {}),
  };
}

function parseLangChoice(choice: string | undefined): LanguageCode | null {
  if (choice === '1') return 'EN';
  if (choice === '2') return 'AM';
  if (choice === '3') return 'AO';
  return null;
}

async function listActiveBookableRoutes() {
  const trips = await db.orm.public.Trip.include('route', (r) =>
    r.include('originStation').include('destinationStation'),
  )
    .include('vehicle')
    .include('reservations')
    .orderBy((t) => t.plannedDeparture.asc())
    .all();

  const now = new Date();
  const routeMap = new Map<
    string,
    {
      routeId: string;
      origin: string;
      destination: string;
      fareEtb: number;
      trips: Array<{
        id: string;
        plannedDeparture: Date;
        fareEtb: number;
        availableSeats: number;
      }>;
    }
  >();

  for (const trip of trips) {
    if (!BOOKABLE_TRIP_STATUSES.has(trip.status)) continue;
    if (!trip.route || !trip.route.isActive || !trip.vehicle) continue;

    let occupied = 0;
    for (const res of trip.reservations) {
      if (res.status === 'Confirmed') occupied += 1;
      else if (
        res.status === 'Locked' &&
        res.lockedUntil !== null &&
        res.lockedUntil.getTime() > now.getTime()
      ) {
        occupied += 1;
      }
    }

    const availableSeats = Math.max(0, trip.vehicle.seatCapacity - occupied);
    const fareEtb = decimalToNumber(trip.route.officialFare);
    const origin = trip.route.originStation?.city ?? '';
    const destination = trip.route.destinationStation?.city ?? '';

    const entry = routeMap.get(trip.routeId) ?? {
      routeId: trip.routeId,
      origin,
      destination,
      fareEtb,
      trips: [],
    };
    entry.trips.push({
      id: trip.id,
      plannedDeparture: trip.plannedDeparture,
      fareEtb,
      availableSeats,
    });
    routeMap.set(trip.routeId, entry);
  }

  return Array.from(routeMap.values()).slice(0, 6);
}

async function handlePassengerUssdRequest(input: UssdRequestInput): Promise<UssdResponsePayload> {
  const normalizedPhone = normalizeEthiopianPhone(input.phoneNumber);
  const trimmedText = input.text.trim();

  if (trimmedText === '') {
    return makePassengerUssdResponse(
      input.sessionId,
      'CON',
      'Welcome to Safar (*842#)\n1. English\n2. አማርኛ\n3. Afaan Oromoo',
    );
  }

  const parts = trimmedText.split('*').map((p) => p.trim());
  const lang = parseLangChoice(parts[0]);
  if (!lang) {
    return makePassengerUssdResponse(
      input.sessionId,
      'END',
      'Invalid language choice. Please dial *842# again.',
    );
  }

  const t = PASSENGER_USSD_STRINGS[lang];

  // Level 1: Language selected -> Main menu
  if (parts.length === 1) {
    return makePassengerUssdResponse(input.sessionId, 'CON', t.mainMenu, { lang });
  }

  const action = parts[1];

  // Branch 1: Search & Book Trip
  if (action === '1') {
    const routes = await listActiveBookableRoutes();

    if (parts.length === 2) {
      if (routes.length === 0) {
        return makePassengerUssdResponse(input.sessionId, 'END', t.noRoutes, { lang });
      }
      const lines = routes.map(
        (r, i) => `${i + 1}. ${r.origin} -> ${r.destination} (${r.fareEtb} ETB)`,
      );
      return makePassengerUssdResponse(
        input.sessionId,
        'CON',
        `${t.selectRoute}\n${lines.join('\n')}`,
        { lang },
      );
    }

    const routeIdx = Number.parseInt(parts[2] ?? '', 10) - 1;
    const selectedRoute = routes[routeIdx];
    if (!Number.isInteger(routeIdx) || routeIdx < 0 || !selectedRoute) {
      return makePassengerUssdResponse(input.sessionId, 'END', t.invalidChoice, { lang });
    }

    const routeTrips = selectedRoute.trips.slice(0, 5);
    if (parts.length === 3) {
      if (routeTrips.length === 0) {
        return makePassengerUssdResponse(input.sessionId, 'END', t.noTrips, { lang });
      }
      const lines = routeTrips.map(
        (trip, i) =>
          `${i + 1}. ${formatDepartureShort(trip.plannedDeparture)} | ${trip.fareEtb} ETB | ${trip.availableSeats} left`,
      );
      return makePassengerUssdResponse(
        input.sessionId,
        'CON',
        `${t.selectTrip}\n${lines.join('\n')}`,
        { lang },
      );
    }

    const tripIdx = Number.parseInt(parts[3] ?? '', 10) - 1;
    const selectedTrip = routeTrips[tripIdx];
    if (!Number.isInteger(tripIdx) || tripIdx < 0 || !selectedTrip) {
      return makePassengerUssdResponse(input.sessionId, 'END', t.invalidChoice, { lang });
    }

    const passenger = await db.orm.public.Passenger.where({
      phone: normalizedPhone,
    }).first();

    try {
      const held = await db.transaction(async (tx) =>
        holdSeatCore(tx, {
          tripId: selectedTrip.id,
          passengerId: passenger?.id ?? null,
          walkInPhone: passenger ? null : normalizedPhone,
          walkInName: passenger?.name ?? null,
          channel: 'USSD',
          actor: {
            id: passenger?.id ?? `ussd:${normalizedPhone}`,
            role: passenger ? 'PASSENGER' : 'USSD_GUEST',
          },
        }),
      );

      publishTripChanged(selectedTrip.id);

      const sms = await sendTicketReceiptSms({
        to: normalizedPhone,
        receipt: {
          lang,
          kind: 'HELD',
          bookingCode: held.reservation.bookingCode,
          origin: held.trip.origin,
          destination: held.trip.destination,
          plannedDeparture: held.trip.plannedDeparture,
          seatNo: held.reservation.seatNo,
          amountEtb: held.fareEtb,
          plateNo: held.trip.plateNo,
          lockedUntil: held.reservation.lockedUntil,
        },
      });

      const msg = t.holdConfirmed({
        bookingCode: held.reservation.bookingCode,
        origin: held.trip.origin,
        destination: held.trip.destination,
        seatNo: held.reservation.seatNo,
        fareEtb: held.fareEtb,
        ttlMinutes: env.SEAT_LOCK_TTL_MINUTES,
      });

      return makePassengerUssdResponse(input.sessionId, 'END', msg, {
        lang,
        bookingCode: held.reservation.bookingCode,
        smsPreview: sms.message,
      });
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'TRIP_SOLD_OUT') {
        return makePassengerUssdResponse(input.sessionId, 'END', t.soldOut, { lang });
      }
      if (code === 'TRIP_NOT_BOOKABLE' || code === 'TRIP_NOT_FOUND') {
        return makePassengerUssdResponse(input.sessionId, 'END', t.tripUnavailable, { lang });
      }
      throw err;
    }
  }

  // Branch 2: Check Booking
  if (action === '2') {
    if (parts.length === 2) {
      return makePassengerUssdResponse(input.sessionId, 'CON', t.enterBookingCodeCheck, { lang });
    }

    const bookingCode = (parts[2] ?? '').toUpperCase();
    const reservation = await db.orm.public.Reservation.where({ bookingCode })
      .include('passenger')
      .include('trip', (tr) =>
        tr.include('route', (r) =>
          r.include('originStation').include('destinationStation'),
        ),
      )
      .first();

    const phoneMatches =
      reservation !== null &&
      ((reservation.walkInPhone !== null &&
        normalizeEthiopianPhone(reservation.walkInPhone) === normalizedPhone) ||
        (reservation.passenger?.phone !== undefined &&
          normalizeEthiopianPhone(reservation.passenger.phone) === normalizedPhone));

    if (!reservation || !phoneMatches) {
      return makePassengerUssdResponse(input.sessionId, 'END', t.bookingNotFound, { lang });
    }

    const origin = reservation.trip?.route?.originStation?.city ?? '';
    const destination = reservation.trip?.route?.destinationStation?.city ?? '';
    const fareEtb = reservation.trip?.route
      ? decimalToNumber(reservation.trip.route.officialFare)
      : 0;

    const effectiveStatus = isReservationLockExpired(reservation)
      ? 'Expired'
      : reservation.status;

    return makePassengerUssdResponse(
      input.sessionId,
      'END',
      t.bookingStatus({
        bookingCode: reservation.bookingCode,
        status: effectiveStatus,
        origin,
        destination,
        seatNo: reservation.seatNo,
        fareEtb,
      }),
      { lang, bookingCode: reservation.bookingCode },
    );
  }

  // Branch 3: Cancel Seat Hold
  if (action === '3') {
    if (parts.length === 2) {
      return makePassengerUssdResponse(input.sessionId, 'CON', t.enterBookingCodeCancel, { lang });
    }

    const bookingCode = (parts[2] ?? '').toUpperCase();
    const now = new Date();

    const outcome = await db.transaction(async (tx) => {
      const reservation = await tx.orm.public.Reservation.where({ bookingCode })
        .forUpdate()
        .first();

      if (!reservation) {
        return { kind: 'NOT_FOUND' as const };
      }

      let ownerPhone = reservation.walkInPhone
        ? normalizeEthiopianPhone(reservation.walkInPhone)
        : null;
      if (!ownerPhone && reservation.passengerId) {
        const passenger = await tx.orm.public.Passenger.where({
          id: reservation.passengerId,
        }).first();
        ownerPhone = passenger ? normalizeEthiopianPhone(passenger.phone) : null;
      }

      if (!ownerPhone || ownerPhone !== normalizedPhone) {
        return { kind: 'NOT_FOUND' as const };
      }

      if (reservation.status === 'Confirmed') {
        return { kind: 'CONFIRMED' as const };
      }
      if (reservation.status === 'Cancelled') {
        return { kind: 'ALREADY_CANCELLED' as const };
      }
      if (isReservationLockExpired(reservation, now)) {
        if (reservation.status !== 'Expired') {
          await tx.orm.public.Reservation.where({ id: reservation.id }).update({
            status: 'Expired',
            updatedAt: now,
          });
          await logAudit(
            {
              entityType: 'Reservation',
              entityId: reservation.id,
              action: 'RESERVATION_EXPIRED',
              oldValue: { status: reservation.status },
              newValue: { status: 'Expired' },
              actorId: `ussd:${normalizedPhone}`,
              actorRole: 'SYSTEM',
              channel: 'USSD',
            },
            tx,
          );
        }
        return { kind: 'EXPIRED' as const };
      }

      await tx.orm.public.Reservation.where({ id: reservation.id }).update({
        status: 'Cancelled',
        lockedUntil: null,
        updatedAt: now,
      });

      await logAudit(
        {
          entityType: 'Reservation',
          entityId: reservation.id,
          action: 'RESERVATION_RELEASED',
          oldValue: {
            status: reservation.status,
            lockedUntil: reservation.lockedUntil?.toISOString() ?? null,
          },
          newValue: { status: 'Cancelled', lockedUntil: null },
          actorId: reservation.passengerId ?? `ussd:${normalizedPhone}`,
          actorRole: reservation.passengerId ? 'PASSENGER' : 'USSD_GUEST',
          channel: 'USSD',
        },
        tx,
      );

      return { kind: 'CANCELLED' as const };
    });
    publishReservationChanged({ bookingCode });

    if (outcome.kind === 'NOT_FOUND') {
      return makePassengerUssdResponse(input.sessionId, 'END', t.bookingNotFound, { lang });
    }
    if (outcome.kind === 'CONFIRMED') {
      return makePassengerUssdResponse(input.sessionId, 'END', t.bookingAlreadyConfirmed, { lang });
    }
    if (outcome.kind === 'EXPIRED') {
      return makePassengerUssdResponse(input.sessionId, 'END', t.bookingExpired, { lang });
    }
    if (outcome.kind === 'ALREADY_CANCELLED') {
      return makePassengerUssdResponse(input.sessionId, 'END', t.bookingAlreadyCancelled, { lang });
    }
    return makePassengerUssdResponse(input.sessionId, 'END', t.holdCancelled(bookingCode), {
      lang,
      bookingCode,
    });
  }

  return makePassengerUssdResponse(input.sessionId, 'END', t.invalidChoice, { lang });
}


export interface UssdSmsGatewayStatus {
  id: 'ussd_sms';
  name: string;
  shortcode: string;
  supportedLanguages: readonly LanguageCode[];
  mode: 'simulated' | 'live';
  status: 'Healthy' | 'Degraded';
  latencyMs: number;
  recentSmsCount: number;
  lastCheckedAt: string;
}

export async function getUssdSmsGatewayHealth(): Promise<UssdSmsGatewayStatus> {
  const shortcodeValid = env.USSD_SERVICE_CODE.startsWith('*') && env.USSD_SERVICE_CODE.endsWith('#');
  return {
    id: 'ussd_sms',
    name: `USSD (${env.USSD_SERVICE_CODE}) & Multilingual SMS`,
    shortcode: env.USSD_SERVICE_CODE,
    supportedLanguages: ['EN', 'AM', 'AO'],
    mode: 'simulated',
    status: shortcodeValid ? 'Healthy' : 'Degraded',
    latencyMs: 14,
    recentSmsCount: getRecentSimulatedSms().length,
    lastCheckedAt: new Date().toISOString(),
  };
}
