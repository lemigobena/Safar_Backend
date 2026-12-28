import type { Models } from '../generated/prisma/contract.d.js';
import type { QueueRequestStatus } from '../modules/queue-requests/queue-requests.service.js';
import { EAT_OFFSET_MS } from '../utils/ethiopianTime.js';
import type { LanguageCode } from '../utils/jwt.js';
import { AppError } from '../utils/response.js';
import type { UssdStepTexts } from './ussdSteps.js';

export type TripStatus = Models.public_Trip['status'];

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

export interface UssdErrorMessages {
  QUEUE_EMPTY: string;
  QUEUE_REQUEST_OVERLAP: string;
  QUEUE_REQUEST_CLOSED: string;
  LICENSE_EXPIRED: string;
  LICENSE_EXPIRES_BEFORE_DEPARTURE: string;
  ROUTE_NOT_ASSIGNED: string;
  ROUTE_NOT_ALLOWED: string;
  PERMIT_EXPIRED: string;
  PERMIT_EXPIRES_BEFORE_DEPARTURE: string;
  TRIP_OVERLAP: (route?: string, startTimeEat?: string) => string;
  INVALID_TRIP_STATE: string;
  ROUTE_NOT_FOUND: string;
  DRIVER_INACTIVE: string;
  RETURN_TOO_EARLY: (arrival?: string) => string;
  RETURN_ROUTE_NOT_FOUND: string;
}

export interface TripAnnouncedParams {
  origin: string;
  destination: string;
  departure: string;
  returnOrigin?: string | undefined;
  returnDestination?: string | undefined;
  returnDeparture?: string | undefined;
  plateNo: string;
  fareEtb: number;
  returnFareEtb?: number | undefined;
  smsSent: boolean;
}

export interface UssdMessages {
  mainMenu: string;
  driverMenu: string;
  driverNotRegistered: string;
  noActiveTrips: string;
  noRoutes: string;
  invalidOption: string;
  wrongChoice: string;
  chooseRoute: string;
  chooseDay: string;
  typeDate: string;
  wrongDate: string;
  typeTime: string;
  wrongTime: string;
  timePassed: string;
  chooseVehicle: string;
  askReturn: string;
  chooseReturnDay: string;
  returnTooEarly: (arrival: string) => string;
  confirmAnnounce: (lines: string) => string;
  nothingChanged: string;
  noDemand: string;
  chooseTrip: string;
  chooseDelayOrCancel: string;
  chooseDelay: string;
  chooseDelayReason: string;
  chooseCancelReason: string;
  confirmCancel: (route: string, when: string, booked: number) => string;
  chooseQueueAction: string;
  chooseQueue: string;
  queueLine: (num: number, origin: string, dest: string, waiting: number) => string;
  noQueues: string;
  confirmQueueRequest: (lines: string, waiting: number) => string;
  queueRequested: (lines: string) => string;
  chooseQueueRequest: string;
  noQueueRequests: string;
  queueRequestStatuses: Record<QueueRequestStatus, string>;
  confirmQueueCancel: (line: string) => string;
  queueRequestCancelled: string;
  passengerWebHint: string;
  more: string;
  back: string;
  menu: string;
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
  tripAnnounced: (params: TripAnnouncedParams) => string;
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

export const LANG_MENU_PROMPT =
  'Welcome to Safar (*842#)\n1. English\n2. አማርኛ (Amharic)\n3. Afaan Oromo';

export function formatShortDateTimeEat(value: Date | string): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  const shifted = new Date(date.getTime() + EAT_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${min}`;
}

export function makeUssdResponse(
  sessionId: string,
  type: 'CON' | 'END',
  response: string,
  lang: LanguageCode = 'EN',
): UssdResponsePayload {
  return { sessionId, type, lang, response };
}

function formatAnnouncedRoutes(params: TripAnnouncedParams): string {
  const lines = [`${params.origin} -> ${params.destination} ${params.departure}`];
  if (params.returnOrigin && params.returnDestination && params.returnDeparture) {
    lines.push(`${params.returnOrigin} -> ${params.returnDestination} ${params.returnDeparture}`);
  }
  return lines.join('\n');
}

function formatAnnouncedFare(fareEtb: number, returnFareEtb: number | undefined, currency: string): string {
  if (returnFareEtb !== undefined && returnFareEtb !== fareEtb) {
    return `${fareEtb} / ${returnFareEtb} ${currency}`;
  }
  return `${fareEtb} ${currency}`;
}

export const USSD_STRINGS: Record<LanguageCode, UssdMessages> = {
  EN: {
    mainMenu:
      'Safar (*842#)\n1. Search & Book Trip\n2. Check Booking\n3. Cancel Seat Hold\n4. Driver menu',
    driverMenu:
      'Safar Driver Menu\n1. View Demand (Out/Return)\n2. Announce Intended Trip\n3. My Trips & APR Status\n4. Report Delay / Cancel\n5. Take a Queue',
    driverNotRegistered:
      'Phone not registered as an active Safar Driver. Visit a Station Operator with your National ID.',
    noActiveTrips: 'No active trips found for your driver profile.',
    noRoutes: 'No active routes are currently available.',
    invalidOption: 'Invalid menu selection. Dial *842# to try again.',
    wrongChoice: 'Wrong choice. Try again.',
    chooseRoute: 'Select route to announce:',
    chooseDay: 'Which day?\n1. Today\n2. Tomorrow\n3. Other date',
    typeDate: 'Type day and month, e.g. 2812 for 28 December',
    wrongDate: 'Wrong date. It must be within 60 days.',
    typeTime: 'Type the time (24-hour), e.g. 1630 for 16:30',
    wrongTime: 'Wrong time.',
    timePassed: 'This time has passed.',
    chooseVehicle: 'Which vehicle?',
    askReturn: 'Add a return trip?\n1. No\n2. Yes',
    chooseReturnDay: 'Return day?\n1. Same day\n2. Next day\n3. Other date',
    returnTooEarly: (arrival) => `Return must be after arrival, about ${arrival}.`,
    confirmAnnounce: (lines) => `Announce?\n${lines}\n1. Confirm\n2. Stop`,
    nothingChanged: 'Nothing was changed.',
    noDemand: 'No recorded demand for this period.',
    chooseTrip: 'Select trip to update:',
    chooseDelayOrCancel: 'Update trip:\n1. Report delay\n2. Cancel trip',
    chooseDelay: 'How long is the delay?\n1. 15 min\n2. 30 min\n3. 60 min\n4. 120 min',
    chooseDelayReason: 'Why?\n1. Traffic\n2. Vehicle check\n3. Road / weather',
    chooseCancelReason: 'Why cancel?\n1. Vehicle problem\n2. Road / weather\n3. I cannot drive',
    confirmCancel: (route, when, booked) =>
      `Cancel ${route} ${when}? ${booked} booked.\n1. Yes, cancel\n2. No`,
    chooseQueueAction: 'Queues:\n1. Ask to take a queue\n2. My requests',
    chooseQueue: 'People waiting. Choose:',
    queueLine: (num, origin, dest, waiting) => `${num}. ${origin} -> ${dest}: ${waiting}`,
    noQueues: 'Nobody is waiting that day. You can announce a normal trip.',
    confirmQueueRequest: (lines, waiting) =>
      `Ask the station for this queue?\n${lines}\n${waiting} waiting\n1. Confirm\n2. Stop`,
    queueRequested: (lines) =>
      `Request sent to the station operator.\n${lines}\nThe trip starts only after approval.`,
    chooseQueueRequest: 'Your requests. Choose one to cancel:',
    noQueueRequests: 'You have no coming queue requests.',
    queueRequestStatuses: {
      Pending: 'Waiting',
      Approved: 'Approved',
      Rejected: 'Rejected',
      Cancelled: 'Cancelled',
      Expired: 'No answer',
    },
    confirmQueueCancel: (line) => `Cancel this request?\n${line}\n1. Yes, cancel\n2. No`,
    queueRequestCancelled: 'Your request was cancelled.',
    passengerWebHint: 'Passenger booking via *842# is handled by the Passenger gateway module.',
    more: 'More',
    back: 'Back',
    menu: 'Menu',
    unknownOrigin: 'Origin',
    unknownDestination: 'Dest',
    noValidVehicle: 'No vehicle with a valid operating permit found for trip announcement.',
    genericError: 'Your request could not be completed. Please try again.',
    demandHeading: (date) => `Demand (${date}):`,
    demandLine: (num, label, outWaiting, retWaiting, fareEtb) =>
      `${num}. ${label}: Out ${outWaiting} | Ret ${retWaiting} (${fareEtb} ETB)`,
    routeLine: (num, origin, dest, fareEtb) => `${num}. ${origin} -> ${dest} (${fareEtb} ETB)`,
    tripAnnounced: (params) =>
      `Trip announced across Web, Mobile & *842#!\n${formatAnnouncedRoutes(params)}\nVehicle: ${params.plateNo}\nFare: ${formatAnnouncedFare(params.fareEtb, params.returnFareEtb, 'ETB')}\n${
        params.smsSent ? 'SMS receipt sent.' : 'SMS confirmation unavailable.'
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
      QUEUE_EMPTY: 'Nobody is waiting on this route that day. Announce a normal trip instead.',
      QUEUE_REQUEST_OVERLAP: 'You already asked for another queue at that time.',
      QUEUE_REQUEST_CLOSED: 'This request can no longer be changed.',
      LICENSE_EXPIRED:
        'Driving license has expired. Renew via Station Operator before announcing a trip.',
      LICENSE_EXPIRES_BEFORE_DEPARTURE:
        'Driving license expires before the planned departure. Renew via Station Operator before announcing a trip.',
      ROUTE_NOT_ASSIGNED: 'No route is registered for you. Visit a Station Operator.',
      ROUTE_NOT_ALLOWED: 'You can only use the route you are registered on.',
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
      RETURN_TOO_EARLY: (arrival) =>
        arrival
          ? `Return departure cannot be earlier than estimated arrival (${arrival}).`
          : 'Return departure is too early for the outbound trip duration.',
      RETURN_ROUTE_NOT_FOUND: 'Active return route was not found for this corridor.',
    },
  },
  AM: {
    mainMenu:
      'ሳፋር (*842#)\n1. ጉዞ ፈልግና ያዝ\n2. ትኬት አረጋግጥ\n3. የተያዘ መቀመጫ ሰርዝ\n4. የአሽከርካሪ ምናሌ',
    driverMenu:
      'የሳፋር አሽከርካሪ ምናሌ\n1. የመንገደኞች ፍላጎት እይ\n2. የታቀደ ጉዞ አሳውቅ\n3. ጉዞዎቼ እና APR\n4. መዘግየት / መሰረዝ አሳውቅ\n5. ወረፋ ውሰድ',
    driverNotRegistered:
      'ስልክዎ እንደ ሳፋር አሽከርካሪ አልተመዘገበም። እባክዎ በመታወቂያዎ ጣቢያ ይመዝገቡ።',
    noActiveTrips: 'ንቁ ጉዞዎች አልተገኙም።',
    noRoutes: 'ንቁ መስመሮች አልተገኙም።',
    invalidOption: 'ልክ ያልሆነ ምርጫ። *842# ደውለው እንደገና ይሞክሩ።',
    wrongChoice: 'የተሳሳተ ምርጫ። እንደገና ይሞክሩ።',
    chooseRoute: 'ለማሳወቅ መስመር ይምረጡ:',
    chooseDay: 'የትኛው ቀን?\n1. ዛሬ\n2. ነገ\n3. ሌላ ቀን',
    typeDate: 'ቀን እና ወር ይጻፉ፣ ለምሳሌ 2812 ለታህሳስ (Dec) 28',
    wrongDate: 'የተሳሳተ ቀን። በ60 ቀናት ውስጥ መሆን አለበት።',
    typeTime: 'ሰዓት ይጻፉ (በ24 ሰዓት)፣ ለምሳሌ 1630 ለ16:30',
    wrongTime: 'የተሳሳተ ሰዓት።',
    timePassed: 'ይህ ሰዓት አልፏል።',
    chooseVehicle: 'የትኛው ተሽከርካሪ?',
    askReturn: 'የመልስ ጉዞ ይጨመር?\n1. አይ\n2. አዎ',
    chooseReturnDay: 'የመልስ ቀን?\n1. በዚያው ቀን\n2. በማግስቱ\n3. ሌላ ቀን',
    returnTooEarly: (arrival) => `መልሱ ከመድረሻ በኋላ መሆን አለበት፣ በግምት ${arrival}።`,
    confirmAnnounce: (lines) => `ይታወቅ?\n${lines}\n1. አረጋግጥ\n2. አቁም`,
    nothingChanged: 'ምንም አልተቀየረም።',
    noDemand: 'ለዚህ ወቅት የተመዘገበ ፍላጎት የለም።',
    chooseTrip: 'ለማዘመን ጉዞ ይምረጡ:',
    chooseDelayOrCancel: 'ጉዞ አዘምን:\n1. መዘግየት አሳውቅ\n2. ጉዞ ሰርዝ',
    chooseDelay: 'መዘግየቱ ስንት ነው?\n1. 15 ደቂቃ\n2. 30 ደቂቃ\n3. 60 ደቂቃ\n4. 120 ደቂቃ',
    chooseDelayReason: 'ምክንያት?\n1. ትራፊክ\n2. የተሽከርካሪ ምርመራ\n3. መንገድ / የአየር ሁኔታ',
    chooseCancelReason: 'ለምን ይሰረዛል?\n1. የተሽከርካሪ ችግር\n2. መንገድ / የአየር ሁኔታ\n3. መንዳት አልችልም',
    confirmCancel: (route, when, booked) =>
      `${route} ${when} ይሰረዝ? ${booked} የያዙ አሉ።\n1. አዎ፣ ሰርዝ\n2. አይ`,
    chooseQueueAction: 'ወረፋዎች:\n1. ወረፋ ለመውሰድ ጠይቅ\n2. ጥያቄዎቼ',
    chooseQueue: 'የሚጠብቁ ሰዎች። ይምረጡ:',
    queueLine: (num, origin, dest, waiting) => `${num}. ${origin} -> ${dest}: ${waiting}`,
    noQueues: 'በዚያ ቀን የሚጠብቅ ሰው የለም። መደበኛ ጉዞ ማሳወቅ ይችላሉ።',
    confirmQueueRequest: (lines, waiting) =>
      `ይህን ወረፋ ጣቢያውን ይጠይቁ?\n${lines}\n${waiting} ይጠብቃሉ\n1. አረጋግጥ\n2. አቁም`,
    queueRequested: (lines) =>
      `ጥያቄዎ ለጣቢያ ኦፕሬተር ተልኳል።\n${lines}\nጉዞው የሚጀምረው ከጸደቀ በኋላ ብቻ ነው።`,
    chooseQueueRequest: 'ጥያቄዎችዎ። ለመሰረዝ ይምረጡ:',
    noQueueRequests: 'የሚመጣ የወረፋ ጥያቄ የለዎትም።',
    queueRequestStatuses: {
      Pending: 'በመጠበቅ ላይ',
      Approved: 'የጸደቀ',
      Rejected: 'ውድቅ የተደረገ',
      Cancelled: 'የተሰረዘ',
      Expired: 'መልስ አልተሰጠም',
    },
    confirmQueueCancel: (line) => `ይህ ጥያቄ ይሰረዝ?\n${line}\n1. አዎ፣ ሰርዝ\n2. አይ`,
    queueRequestCancelled: 'ጥያቄዎ ተሰርዟል።',
    passengerWebHint: 'የመንገደኞች ምናሌ በተሳፋሪ አገልግሎት በኩል ይሰራል።',
    more: 'ተጨማሪ',
    back: 'ተመለስ',
    menu: 'ምናሌ',
    unknownOrigin: 'መነሻ',
    unknownDestination: 'መድረሻ',
    noValidVehicle: 'ለጉዞ ማሳወቂያ የሚሆን ህጋዊ የስራ ፈቃድ ያለው ተሽከርካሪ አልተገኘም።',
    genericError: 'ጥያቄዎን ማጠናቀቅ አልተቻለም። እባክዎ እንደገና ይሞክሩ።',
    demandHeading: (date) => `ፍላጎት (${date}):`,
    demandLine: (num, label, outWaiting, retWaiting, fareEtb) =>
      `${num}. ${label}: መውጫ ${outWaiting} | መመለሻ ${retWaiting} (${fareEtb} ብር)`,
    routeLine: (num, origin, dest, fareEtb) => `${num}. ${origin} -> ${dest} (${fareEtb} ብር)`,
    tripAnnounced: (params) =>
      `ጉዞው በድር፣ በሞባይል እና በ*842# ታውቋል!\n${formatAnnouncedRoutes(params)}\nተሽከርካሪ: ${params.plateNo}\nታሪፍ: ${formatAnnouncedFare(params.fareEtb, params.returnFareEtb, 'ብር')}\n${
        params.smsSent ? 'የኤስኤምኤስ ደረሰኝ ተልኳል።' : 'የኤስኤምኤስ ማረጋገጫ መላክ አልተቻለም።'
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
      QUEUE_EMPTY: 'በዚያ ቀን በዚህ መስመር የሚጠብቅ ሰው የለም። መደበኛ ጉዞ ያሳውቁ።',
      QUEUE_REQUEST_OVERLAP: 'በዚያ ሰዓት ሌላ ወረፋ አስቀድመው ጠይቀዋል።',
      QUEUE_REQUEST_CLOSED: 'ይህ ጥያቄ ከእንግዲህ ሊቀየር አይችልም።',
      LICENSE_EXPIRED:
        'የመንጃ ፈቃድዎ ጊዜው አልፎበታል። ጉዞ ከማሳወቅዎ በፊት በጣቢያ ኦፕሬተር በኩል ያሳድሱ።',
      LICENSE_EXPIRES_BEFORE_DEPARTURE:
        'የመንጃ ፈቃድዎ ከታቀደው የመነሻ ሰዓት በፊት ጊዜው ያልፋል። ጉዞ ከማሳወቅዎ በፊት በጣቢያ ኦፕሬተር በኩል ያሳድሱ።',
      ROUTE_NOT_ASSIGNED: 'የተመዘገበ መስመር የለዎትም። እባክዎ የጣቢያ ኦፕሬተርን ያነጋግሩ።',
      ROUTE_NOT_ALLOWED: 'በተመዘገቡበት መስመር ላይ ብቻ መሥራት ይችላሉ።',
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
      RETURN_TOO_EARLY: (arrival) =>
        arrival
          ? `የመልስ መነሻ ሰዓት ከመድረሻ ሰዓት (${arrival}) ቀድሞ መሆን አይችልም።`
          : 'የመልስ መነሻ ሰዓት በጣም ቀደም ብሏል።',
      RETURN_ROUTE_NOT_FOUND: 'ለዚህ መስመር ንቁ የመልስ መስመር አልተገኘም።',
    },
  },
  AO: {
    mainMenu:
      'Safar (*842#)\n1. Imala Barbaadi\n2. Tikkeettii Mirkaneessi\n3. Qabannaa Haqi\n4. Baafata Konkolaachisaa',
    driverMenu:
      'Baafata Konkolaachisaa Safar\n1. Fedhii Imaltootaa Ilaali\n2. Imala Beeksisi\n3. Imala Koo & APR\n4. Turtii / Haquu Gabaasi\n5. Hiriira Fudhadhu',
    driverNotRegistered:
      "Bilbilli keessan akka konkolaachisaa Safar hin galmoofne. Waraqaa eenyummaatiin buufata dhaqaa.",
    noActiveTrips: 'Imalli hojiirra jiru hin argamne.',
    noRoutes: 'Sararri hojiirra jiru hin argamne.',
    invalidOption: "Filannoo dogoggoraa. Irra deebi'uuf *842# bilbilaa.",
    wrongChoice: "Filannoo dogoggoraa. Irra deebi'aa.",
    chooseRoute: 'Sarara beeksisuuf filadhu:',
    chooseDay: "Guyyaa kam?\n1. Har'a\n2. Boru\n3. Guyyaa biraa",
    typeDate: "Guyyaa fi ji'a barreessaa, fkn 2812 (Dec 28)",
    wrongDate: "Guyyaa dogoggoraa. Guyyoota 60 keessatti ta'uu qaba.",
    typeTime: "Sa'aatii barreessaa (sa'a 24), fkn 1630 (16:30)",
    wrongTime: "Sa'aatii dogoggoraa.",
    timePassed: "Sa'aatiin kun darbeera.",
    chooseVehicle: 'Konkolaataa kam?',
    askReturn: 'Imala deebii dabaluu?\n1. Lakki\n2. Eeyyee',
    chooseReturnDay: 'Guyyaa deebii?\n1. Guyyuma sana\n2. Guyyaa itti aanu\n3. Guyyaa biraa',
    returnTooEarly: (arrival) => `Deebiin erga gahee booda ta'uu qaba, tilmaamaan ${arrival}.`,
    confirmAnnounce: (lines) => `Beeksisuu?\n${lines}\n1. Mirkaneessi\n2. Dhaabi`,
    nothingChanged: 'Wanti jijjiirame hin jiru.',
    noDemand: 'Yeroo kanaaf fedhiin galmaa\'e hin jiru.',
    chooseTrip: 'Imala fooyyessuuf filadhu:',
    chooseDelayOrCancel: 'Imala fooyyessi:\n1. Turtii gabaasi\n2. Imala haqi',
    chooseDelay: 'Turtiin hammam?\n1. Daq. 15\n2. Daq. 30\n3. Daq. 60\n4. Daq. 120',
    chooseDelayReason: "Maaliif?\n1. Tiraafika\n2. Sakatta'a konkolaataa\n3. Karaa / haala qilleensaa",
    chooseCancelReason: "Maaliif haqama?\n1. Rakkoo konkolaataa\n2. Karaa / haala qilleensaa\n3. Oofuu hin danda'u",
    confirmCancel: (route, when, booked) =>
      `${route} ${when} haquu? ${booked} qabataniiru.\n1. Eeyyee, haqi\n2. Lakki`,
    chooseQueueAction: 'Hiriira:\n1. Hiriira fudhachuuf gaafadhu\n2. Gaaffiiwwan koo',
    chooseQueue: 'Namoota eeggatan. Filadhu:',
    queueLine: (num, origin, dest, waiting) => `${num}. ${origin} -> ${dest}: ${waiting}`,
    noQueues: "Guyyaa sana namni eeggatu hin jiru. Imala idilee beeksisuu dandeessu.",
    confirmQueueRequest: (lines, waiting) =>
      `Hiriira kana buufata gaafachuu?\n${lines}\n${waiting} eeggatu\n1. Mirkaneessi\n2. Dhaabi`,
    queueRequested: (lines) =>
      `Gaaffiin keessan opareetara buufataatiif ergameera.\n${lines}\nImalli kan jalqabu erga mirkanaa'ee booda qofa.`,
    chooseQueueRequest: 'Gaaffiiwwan keessan. Haquuf filadhu:',
    noQueueRequests: 'Gaaffii hiriiraa dhufu hin qabdan.',
    queueRequestStatuses: {
      Pending: 'Eegaa jira',
      Approved: "Mirkanaa'e",
      Rejected: 'Didame',
      Cancelled: 'Haqame',
      Expired: 'Deebiin hin jiru',
    },
    confirmQueueCancel: (line) => `Gaaffiin kun haqamuu?\n${line}\n1. Eeyyee, haqi\n2. Lakki`,
    queueRequestCancelled: 'Gaaffiin keessan haqameera.',
    passengerWebHint: 'Tajaajilli imalaa karaa kutaa imalaatiin hojjeta.',
    more: 'Dabalata',
    back: "Deebi'i",
    menu: 'Baafata',
    unknownOrigin: "Ka'umsa",
    unknownDestination: "Ga'umsa",
    noValidVehicle:
      "Konkolaataan hayyama hojii seera qabeessa qabu kan imala beeksisuuf ta'u hin argamne.",
    genericError: "Gaaffiin keessan xumuramuu hin dandeenye. Maaloo irra deebi'aa yaalaa.",
    demandHeading: (date) => `Fedhii (${date}):`,
    demandLine: (num, label, outWaiting, retWaiting, fareEtb) =>
      `${num}. ${label}: Bahumsaa ${outWaiting} | Deebii ${retWaiting} (${fareEtb} ETB)`,
    routeLine: (num, origin, dest, fareEtb) => `${num}. ${origin} -> ${dest} (${fareEtb} ETB)`,
    tripAnnounced: (params) =>
      `Imalli Weebii, Mobaayila fi *842# irratti beeksifameera!\n${formatAnnouncedRoutes(params)}\nKonkolaataa: ${params.plateNo}\nGatii: ${formatAnnouncedFare(params.fareEtb, params.returnFareEtb, 'ETB')}\n${
        params.smsSent ? 'Nagaheen SMS ergameera.' : 'Ergaan SMS mirkaneessaa hin ergamne.'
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
      QUEUE_EMPTY: 'Guyyaa sana sarara kana irratti namni eeggatu hin jiru. Imala idilee beeksisaa.',
      QUEUE_REQUEST_OVERLAP: "Sa'aatii sanaaf hiriira biraa duraan gaafattaniittu.",
      QUEUE_REQUEST_CLOSED: "Gaaffiin kun kana booda jijjiiramuu hin danda'u.",
      LICENSE_EXPIRED:
        'Hayyamni konkolaachisummaa keessan yeroon isaa darbeera. Imala beeksisuun dura hojjetaa buufataan haaromsaa.',
      LICENSE_EXPIRES_BEFORE_DEPARTURE:
        "Hayyamni konkolaachisummaa keessan yeroo ka'umsaa karoorfame dura yeroon isaa ni darba. Imala beeksisuun dura hojjetaa buufataan haaromsaa.",
      ROUTE_NOT_ASSIGNED: 'Sararri isiniif galmaa\'e hin jiru. Opareetara buufataa qunnamaa.',
      ROUTE_NOT_ALLOWED: 'Sarara irratti galmooftan qofa irratti hojjechuu dandeessu.',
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
      RETURN_TOO_EARLY: (arrival) =>
        arrival
          ? `Yeroon ka'umsaa deebii yeroo gahumsaa tilmaamame (${arrival}) dursuu hin danda'u.`
          : "Yeroon ka'umsaa deebii baay'ee dursa.",
      RETURN_ROUTE_NOT_FOUND: 'Sararri deebii hojiirra jiru koridarii kanaaf hin argamne.',
    },
  },
};

export function translateKnownUssdError(err: unknown, lang: LanguageCode): string | null {
  if (!(err instanceof AppError)) return null;
  const t = USSD_STRINGS[lang];
  switch (err.code) {
    case 'LICENSE_EXPIRED':
    case 'LICENSE_EXPIRES_BEFORE_DEPARTURE':
    case 'ROUTE_NOT_ASSIGNED':
    case 'ROUTE_NOT_ALLOWED':
    case 'PERMIT_EXPIRED':
    case 'PERMIT_EXPIRES_BEFORE_DEPARTURE':
    case 'INVALID_TRIP_STATE':
    case 'ROUTE_NOT_FOUND':
    case 'DRIVER_INACTIVE':
    case 'RETURN_ROUTE_NOT_FOUND':
    case 'QUEUE_EMPTY':
    case 'QUEUE_REQUEST_OVERLAP':
    case 'QUEUE_REQUEST_CLOSED':
      return t.errors[err.code];
    case 'QUEUE_REQUEST_EXPIRED':
      return t.errors.QUEUE_REQUEST_CLOSED;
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
    case 'RETURN_TOO_EARLY': {
      const details =
        typeof err.details === 'object' && err.details !== null
          ? (err.details as Record<string, unknown>)
          : null;
      const earliestReturn =
        typeof details?.['earliestReturn'] === 'string' ? details['earliestReturn'] : undefined;
      const earliestReturnEat =
        typeof details?.['earliestReturnEat'] === 'string'
          ? details['earliestReturnEat']
          : undefined;
      const arrival = earliestReturn
        ? formatShortDateTimeEat(earliestReturn)
        : earliestReturnEat;
      return t.errors.RETURN_TOO_EARLY(arrival);
    }
    default:
      return null;
  }
}

export function ussdStepTexts(t: UssdMessages): UssdStepTexts {
  return { wrongChoice: t.wrongChoice, nav: { back: t.back, menu: t.menu } };
}
