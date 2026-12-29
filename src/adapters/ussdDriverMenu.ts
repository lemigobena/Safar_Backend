import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { getDriverRoutes } from '../modules/drivers/assignedRoute.js';
import { getDriverDemand } from '../modules/drivers/drivers.service.js';
import {
  cancelQueueRequest,
  createQueueRequest,
  listDriverQueueRequests,
} from '../modules/queue-requests/queue-requests.service.js';
import {
  announceDriverRoundTrip,
  announceDriverTrip,
  listDriverTrips,
  reportDriverTripDelayOrCancel,
} from '../modules/trips/trips.service.js';
import { getDriverVehicles } from '../modules/vehicles/vehicles.service.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  getEthiopianDate,
} from '../utils/ethiopianTime.js';
import type { LanguageCode } from '../utils/jwt.js';
import { decimalToNumber, normalizeEthiopianPhone } from '../utils/response.js';
import { calculateTripDurationMs } from '../utils/tripDuration.js';
import {
  getUssdTripListSnapshot,
  matchesShownUssdSummary,
  rememberUssdSummary,
  setUssdTripListSnapshot,
} from '../utils/ussdIdempotency.js';
import { formatDriverTripAnnouncedSms, sendSms } from './sms.js';
import { sendSmsOrRetry } from './smsRetry.js';
import {
  parseChoice,
  parseClock,
  parseDayMonth,
  USSD_MORE_KEY,
  UssdPrompt,
  UssdRetry,
  UssdSteps,
  UssdTooManyErrors,
} from './ussdSteps.js';
import {
  formatShortDateTimeEat,
  makeUssdResponse,
  type TripStatus,
  translateKnownUssdError,
  USSD_STRINGS,
  type UssdMessages,
  type UssdResponsePayload,
  ussdStepTexts,
} from './ussdTexts.js';

const CHOICE_PAGE_SIZE = 5;
const DISPLAY_PAGE_SIZE = 4;
const TWELVE_HOURS_MS = 12 * 60 * 60_000;
const PLAIN_POSITIVE_INT_REGEX = /^[1-9]\d*$/;
const MAX_RETURN_TOO_EARLY_ATTEMPTS = 3;

const MY_TRIPS_STATUSES = new Set<string>([
  'Announced',
  'Boarding',
  'Approved',
  'Delayed',
  'Rejected',
]);

const ACTION4_UPDATABLE_STATUSES = new Set<string>([
  'Announced',
  'Boarding',
  'Approved',
  'Delayed',
]);

const DELAY_MINUTES_OPTIONS = [15, 30, 60, 120] as const;
const DELAY_REASON_OPTIONS = [
  'Traffic / Highway',
  'Mechanical Check',
  'Road / Weather',
] as const;
const CANCEL_REASON_OPTIONS = [
  'Mechanical Check',
  'Road / Weather',
  'Driver unavailable',
] as const;

export interface RunDriverMenuParams {
  driver: { id: string; phone: string };
  /** The driver's answers, or the open session when another menu came first. */
  tokens: readonly string[] | UssdSteps;
  lang: LanguageCode;
  t?: UssdMessages | undefined;
  sessionId: string;
  now?: Date | undefined;
  sendSmsFn?: typeof sendSms | undefined;
  formatAnnouncedSmsFn?: typeof formatDriverTripAnnouncedSms | undefined;
}

function comparePlainText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function askPagedChoice<T>(
  steps: UssdSteps,
  items: readonly T[],
  prompt: string,
  moreLabel: string,
  formatItem: (item: T, displayNumber: number) => string,
  pageSize = CHOICE_PAGE_SIZE,
): T {
  let page = 0;
  while (true) {
    const start = page * pageSize;
    const end = Math.min(start + pageSize, items.length);
    const hasMore = end < items.length;
    const lines = items
      .slice(start, end)
      .map((item, idx) => formatItem(item, start + idx + 1));

    if (hasMore) {
      lines.push(`${USSD_MORE_KEY}. ${moreLabel}`);
    }

    const pagePrompt = prompt ? `${prompt}\n${lines.join('\n')}` : lines.join('\n');

    const result = steps.ask<number | 'more'>(pagePrompt, (token) => {
      if (token === USSD_MORE_KEY) {
        return hasMore ? 'more' : new UssdRetry();
      }
      if (!PLAIN_POSITIVE_INT_REGEX.test(token)) {
        return new UssdRetry();
      }
      const choiceNumber = Number(token);
      if (!Number.isSafeInteger(choiceNumber) || choiceNumber < start + 1 || choiceNumber > end) {
        return new UssdRetry();
      }
      return choiceNumber;
    });

    if (result === 'more') {
      page += 1;
      continue;
    }

    const chosen = items[result - 1];
    if (chosen === undefined) {
      throw new Error('Selected USSD list item out of range');
    }
    return chosen;
  }
}

function displayPagedList<T>(
  steps: UssdSteps,
  items: readonly T[],
  moreLabel: string,
  formatItem: (item: T, displayNumber: number) => string,
  options: {
    heading?: string | undefined;
    footer?: string | undefined;
    pageSize?: number | undefined;
  } = {},
): never {
  const pageSize = options.pageSize ?? DISPLAY_PAGE_SIZE;
  let page = 0;

  while (true) {
    const start = page * pageSize;
    const end = Math.min(start + pageSize, items.length);
    const hasMore = end < items.length;

    const lines: string[] = [];
    if (options.heading) {
      lines.push(options.heading);
    }
    for (let idx = start; idx < end; idx += 1) {
      const item = items[idx];
      if (item !== undefined) {
        lines.push(formatItem(item, idx + 1));
      }
    }
    if (options.footer) {
      lines.push(options.footer);
    }

    if (!hasMore) {
      // Stays open, so the driver can go back or to the menu.
      return steps.ask<never>(lines.join('\n'), () => new UssdRetry());
    }

    lines.push(`${USSD_MORE_KEY}. ${moreLabel}`);
    steps.ask<'more'>(lines.join('\n'), (token) => (token === USSD_MORE_KEY ? 'more' : new UssdRetry()));
    page += 1;
  }
}

function askDateFromMenu(
  steps: UssdSteps,
  prompt: string,
  firstOptionDate: string,
  secondOptionDate: string,
  todayEat: string,
  t: UssdMessages,
): string {
  const dayChoice = steps.ask(prompt, parseChoice(3));
  if (dayChoice === 1) {
    return firstOptionDate;
  }
  if (dayChoice === 2) {
    return secondOptionDate;
  }
  return steps.ask(t.typeDate, (token) => parseDayMonth(token, todayEat) ?? new UssdRetry(t.wrongDate));
}

type OwnVehicle = Awaited<ReturnType<typeof getDriverVehicles>>[number];

async function whyCannotDrive(
  driverId: string,
  ownVehicles: readonly OwnVehicle[],
  t: UssdMessages,
  now: Date,
): Promise<string | null> {
  const account = await db.orm.public.Driver.where({ id: driverId }).first();
  if (account && account.licenseExpiry.getTime() <= now.getTime()) {
    return t.errors.LICENSE_EXPIRED;
  }
  if (ownVehicles.length === 0) {
    return t.noValidVehicle;
  }
  if (ownVehicles.every((v) => new Date(v.permitExpiry).getTime() <= now.getTime())) {
    return t.errors.PERMIT_EXPIRED;
  }
  if (!account?.assignedRouteId) {
    return t.errors.ROUTE_NOT_ASSIGNED;
  }
  return null;
}

function askDepartureTime(steps: UssdSteps, dateStr: string, t: UssdMessages, now: Date): Date {
  return steps.ask(t.typeTime, (token) => {
    const clock = parseClock(token);
    if (!clock) {
      return new UssdRetry(t.wrongTime);
    }
    const candidate = ethiopianDateHourToInstant(dateStr, clock.hour, clock.minute);
    if (candidate.getTime() <= now.getTime()) {
      return new UssdRetry(t.timePassed);
    }
    return candidate;
  });
}

/** The only vehicle with a valid permit, the driver's choice, or null when there is none. */
function askVehicle(
  steps: UssdSteps,
  ownVehicles: readonly OwnVehicle[],
  depDate: Date,
  t: UssdMessages,
  now: Date,
): OwnVehicle | null {
  const validVehicles = ownVehicles.filter((v) => {
    const permitMs = new Date(v.permitExpiry).getTime();
    return permitMs > now.getTime() && permitMs > depDate.getTime();
  });
  if (validVehicles.length <= 1) {
    return validVehicles[0] ?? null;
  }
  return askPagedChoice(
    steps,
    validVehicles,
    t.chooseVehicle,
    t.more,
    (v, num) => `${num}. ${v.plateNo} (${v.seatCapacity})`,
    CHOICE_PAGE_SIZE,
  );
}

/** Asks to confirm; false when the driver stops or the details changed since they were shown. */
function askConfirmed(
  steps: UssdSteps,
  prompt: string,
  summary: string,
  phone: string,
  sessionId: string,
  now: Date,
): boolean {
  const phoneKey = normalizeEthiopianPhone(phone);
  let choice: number;
  try {
    choice = steps.ask(prompt, parseChoice(2));
  } catch (err) {
    if (err instanceof UssdPrompt) {
      rememberUssdSummary(phoneKey, sessionId, summary, now.getTime());
    }
    throw err;
  }
  return choice === 1 && matchesShownUssdSummary(phoneKey, sessionId, summary, now.getTime());
}

async function handleDemandAction(
  steps: UssdSteps,
  driver: { id: string },
  sessionId: string,
  lang: LanguageCode,
  t: UssdMessages,
  now: Date,
): Promise<UssdResponsePayload> {
  const todayEat = getEthiopianDate(now);
  const tomorrowEat = addDaysToEthiopianDate(todayEat, 1);
  const dateStr = askDateFromMenu(steps, t.chooseDay, todayEat, tomorrowEat, todayEat, t);

  const demand = await getDriverDemand(driver.id, { date: dateStr });
  if (demand.corridors.length === 0) {
    return makeUssdResponse(sessionId, 'END', t.errors.ROUTE_NOT_ASSIGNED, lang);
  }

  const allZero = demand.corridors.every((c) => c.totalWaiting === 0);
  return displayPagedList(
    steps,
    demand.corridors,
    t.more,
    (c, num) =>
      t.demandLine(
        num,
        c.label,
        c.outbound.totalWaiting,
        c.returnDirection.totalWaiting,
        c.officialFareEtb,
      ),
    {
      heading: t.demandHeading(demand.date),
      footer: allZero ? t.noDemand : undefined,
      pageSize: DISPLAY_PAGE_SIZE,
    },
  );
}

async function handleAnnounceAction(
  steps: UssdSteps,
  driver: { id: string; phone: string },
  sessionId: string,
  lang: LanguageCode,
  t: UssdMessages,
  now: Date,
  sendSmsFn: typeof sendSms,
  formatAnnouncedSmsFn: typeof formatDriverTripAnnouncedSms,
): Promise<UssdResponsePayload> {
  // Say it before the driver answers any question they cannot finish.
  const ownVehicles = await getDriverVehicles(driver.id);
  const blocked = await whyCannotDrive(driver.id, ownVehicles, t, now);
  if (blocked !== null) {
    return makeUssdResponse(sessionId, 'END', blocked, lang);
  }

  const routes = await getDriverRoutes(driver.id);
  if (routes.length === 0) {
    return makeUssdResponse(sessionId, 'END', t.errors.ROUTE_NOT_ASSIGNED, lang);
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

  const chosenRoute = askPagedChoice(
    steps,
    routes,
    t.chooseRoute,
    t.more,
    (r, num) =>
      t.routeLine(
        num,
        r.originStation?.city ?? t.unknownOrigin,
        r.destinationStation?.city ?? t.unknownDestination,
        decimalToNumber(r.officialFare),
      ),
    CHOICE_PAGE_SIZE,
  );

  const todayEat = getEthiopianDate(now);
  const tomorrowEat = addDaysToEthiopianDate(todayEat, 1);
  const depDateStr = askDateFromMenu(steps, t.chooseDay, todayEat, tomorrowEat, todayEat, t);

  const depDate = askDepartureTime(steps, depDateStr, t, now);

  const chosenVehicle = askVehicle(steps, ownVehicles, depDate, t, now);
  if (!chosenVehicle) {
    return makeUssdResponse(sessionId, 'END', t.noValidVehicle, lang);
  }

  const reverseRoute = routes.find(
    (r) =>
      r.originStationId === chosenRoute.destinationStationId &&
      r.destinationStationId === chosenRoute.originStationId &&
      r.id !== chosenRoute.id,
  );

  let returnDepDate: Date | null = null;
  if (reverseRoute) {
    const wantReturn = steps.ask(t.askReturn, parseChoice(2));
    if (wantReturn === 2) {
      const goingDurationMs = calculateTripDurationMs(
        chosenRoute.distanceKm,
        env.TRIP_AVERAGE_SPEED_KMH,
        env.TRIP_DEFAULT_DURATION_MINUTES,
      );
      const arrivalDate = new Date(depDate.getTime() + goingDurationMs);
      const arrivalShort = formatShortDateTimeEat(arrivalDate);
      const nextDepDayEat = addDaysToEthiopianDate(depDateStr, 1);

      let tooEarlyCount = 0;
      let returnPrefix: string | null = null;

      while (true) {
        const dayPrompt = returnPrefix ? `${returnPrefix}\n${t.chooseReturnDay}` : t.chooseReturnDay;
        const retDateStr = askDateFromMenu(
          steps,
          dayPrompt,
          depDateStr,
          nextDepDayEat,
          todayEat,
          t,
        );

        const candidateReturnDate = steps.ask(t.typeTime, (token) => {
          const clock = parseClock(token);
          if (!clock) {
            return new UssdRetry(t.wrongTime);
          }
          return ethiopianDateHourToInstant(retDateStr, clock.hour, clock.minute);
        });

        if (candidateReturnDate.getTime() <= arrivalDate.getTime()) {
          tooEarlyCount += 1;
          if (tooEarlyCount >= MAX_RETURN_TOO_EARLY_ATTEMPTS) {
            throw new UssdTooManyErrors();
          }
          returnPrefix = t.returnTooEarly(arrivalShort);
          continue;
        }

        returnDepDate = candidateReturnDate;
        break;
      }
    }
  }

  const outOrigin = chosenRoute.originStation?.city ?? t.unknownOrigin;
  const outDest = chosenRoute.destinationStation?.city ?? t.unknownDestination;
  const summaryLines = [`${outOrigin} -> ${outDest} ${formatShortDateTimeEat(depDate)}`];
  if (reverseRoute && returnDepDate) {
    const retOrigin = reverseRoute.originStation?.city ?? outDest;
    const retDest = reverseRoute.destinationStation?.city ?? outOrigin;
    summaryLines.push(`${retOrigin} -> ${retDest} ${formatShortDateTimeEat(returnDepDate)}`);
  }
  summaryLines.push(`${chosenVehicle.plateNo} (${chosenVehicle.seatCapacity})`);

  const summary = summaryLines.join('\n');
  if (!askConfirmed(steps, t.confirmAnnounce(summary), summary, driver.phone, sessionId, now)) {
    return makeUssdResponse(sessionId, 'END', t.nothingChanged, lang);
  }

  // Keys after the last answer mean the call had already ended: never act again.
  if (steps.remainingTokens().length > 0) {
    return makeUssdResponse(sessionId, 'END', t.invalidOption, lang);
  }

  const sendAnnouncementSms = async (trip: {
    id: string;
    origin: string;
    destination: string;
    plateNo: string;
    plannedDeparture: string;
    officialFareEtb: number;
  }): Promise<boolean> => {
    const smsBody = formatAnnouncedSmsFn({
      lang,
      origin: trip.origin,
      destination: trip.destination,
      plateNo: trip.plateNo,
      plannedDeparture: trip.plannedDeparture,
      fareEtb: trip.officialFareEtb,
    });
    return await sendSmsOrRetry(
      {
        to: driver.phone,
        message: smsBody,
        lang,
        metadata: { tripId: trip.id, channel: 'USSD' },
      },
      `announced:${trip.id}`,
      sendSmsFn,
    );
  };

  if (reverseRoute && returnDepDate) {
    const roundResult = await announceDriverRoundTrip(driver.id, {
      routeId: chosenRoute.id,
      vehicleId: chosenVehicle.id,
      plannedDeparture: depDate.toISOString(),
      returnDeparture: returnDepDate.toISOString(),
      offeredSeats: chosenVehicle.seatCapacity,
      channel: 'USSD',
    });

    const outSmsSent = await sendAnnouncementSms(roundResult.trip);
    const retSmsSent = await sendAnnouncementSms(roundResult.returnTrip);

    return makeUssdResponse(
      sessionId,
      'END',
      t.tripAnnounced({
        origin: roundResult.trip.origin,
        destination: roundResult.trip.destination,
        departure: formatShortDateTimeEat(roundResult.trip.plannedDeparture),
        returnOrigin: roundResult.returnTrip.origin,
        returnDestination: roundResult.returnTrip.destination,
        returnDeparture: formatShortDateTimeEat(roundResult.returnTrip.plannedDeparture),
        plateNo: roundResult.trip.plateNo,
        fareEtb: roundResult.trip.officialFareEtb,
        returnFareEtb: roundResult.returnTrip.officialFareEtb,
        smsSent: outSmsSent && retSmsSent,
      }),
      lang,
    );
  }

  const announced = await announceDriverTrip(driver.id, {
    routeId: chosenRoute.id,
    vehicleId: chosenVehicle.id,
    plannedDeparture: depDate.toISOString(),
    offeredSeats: chosenVehicle.seatCapacity,
    channel: 'USSD',
  });

  const smsSent = await sendAnnouncementSms(announced);

  return makeUssdResponse(
    sessionId,
    'END',
    t.tripAnnounced({
      origin: announced.origin,
      destination: announced.destination,
      departure: formatShortDateTimeEat(announced.plannedDeparture),
      plateNo: announced.plateNo,
      fareEtb: announced.officialFareEtb,
      smsSent,
    }),
    lang,
  );
}

async function handleMyTripsAction(
  steps: UssdSteps,
  driver: { id: string; phone: string },
  sessionId: string,
  lang: LanguageCode,
  t: UssdMessages,
  now: Date,
): Promise<UssdResponsePayload> {
  const trips = await listDriverTrips(driver.id, {});
  const cutoffMs = now.getTime() - TWELVE_HOURS_MS;

  const filtered = trips.filter((trip) => {
    if (!MY_TRIPS_STATUSES.has(trip.status)) {
      return false;
    }
    const effectiveDepMs = new Date(trip.estimatedDeparture ?? trip.plannedDeparture).getTime();
    return effectiveDepMs > cutoffMs;
  });

  if (filtered.length === 0) {
    return makeUssdResponse(sessionId, 'END', t.noActiveTrips, lang);
  }

  filtered.sort((a, b) => {
    const aMs = new Date(a.estimatedDeparture ?? a.plannedDeparture).getTime();
    const bMs = new Date(b.estimatedDeparture ?? b.plannedDeparture).getTime();
    if (aMs !== bMs) return aMs - bMs;
    return comparePlainText(a.id, b.id);
  });

  return displayPagedList(
    steps,
    filtered,
    t.more,
    (trip, num) => {
      const apr = trip.approvalCode ? ` [${trip.approvalCode}]` : '';
      const statusLabel = t.tripStatuses[trip.status as TripStatus] ?? trip.status;
      const depShort = formatShortDateTimeEat(trip.estimatedDeparture ?? trip.plannedDeparture);
      return `${num}. ${trip.origin}->${trip.destination} ${depShort} | ${statusLabel}${apr} (${trip.bookedSeats}/${trip.capacity})`;
    },
    { pageSize: DISPLAY_PAGE_SIZE },
  );
}

async function handleDelayOrCancelAction(
  steps: UssdSteps,
  driver: { id: string; phone: string },
  sessionId: string,
  lang: LanguageCode,
  t: UssdMessages,
  now: Date,
): Promise<UssdResponsePayload> {
  const normalizedPhone = normalizeEthiopianPhone(driver.phone);
  const allTrips = await listDriverTrips(driver.id, {});
  const tripById = new Map(allTrips.map((item) => [item.id, item]));

  let orderedTripIds = getUssdTripListSnapshot(normalizedPhone, sessionId, now.getTime());
  if (orderedTripIds === null) {
    const updatableTrips = allTrips.filter((item) => ACTION4_UPDATABLE_STATUSES.has(item.status));
    if (updatableTrips.length === 0) {
      return makeUssdResponse(sessionId, 'END', t.noActiveTrips, lang);
    }

    updatableTrips.sort((a, b) => {
      const depDiff =
        new Date(a.plannedDeparture).getTime() - new Date(b.plannedDeparture).getTime();
      if (depDiff !== 0) return depDiff;
      return comparePlainText(a.id, b.id);
    });

    orderedTripIds = updatableTrips.map((item) => item.id);
    setUssdTripListSnapshot(normalizedPhone, sessionId, orderedTripIds, now.getTime());
  }

  if (orderedTripIds.length === 0) {
    return makeUssdResponse(sessionId, 'END', t.noActiveTrips, lang);
  }

  const chosenTripId = askPagedChoice(
    steps,
    orderedTripIds,
    t.chooseTrip,
    t.more,
    (tripId, num) => {
      const item = tripById.get(tripId);
      if (!item) {
        return `${num}. ${tripId}`;
      }
      const displayDep = item.estimatedDeparture ?? item.plannedDeparture;
      return `${num}. ${item.origin}->${item.destination} (${formatShortDateTimeEat(displayDep)})`;
    },
    CHOICE_PAGE_SIZE,
  );

  const chosenTrip = tripById.get(chosenTripId);
  if (!chosenTrip || !ACTION4_UPDATABLE_STATUSES.has(chosenTrip.status)) {
    return makeUssdResponse(sessionId, 'END', t.errors.INVALID_TRIP_STATE, lang);
  }

  const updateChoice = steps.ask(t.chooseDelayOrCancel, parseChoice(2));

  if (updateChoice === 1) {
    const delayChoice = steps.ask(t.chooseDelay, parseChoice(4));
    const delayMinutes = DELAY_MINUTES_OPTIONS[delayChoice - 1];
    const reasonChoice = steps.ask(t.chooseDelayReason, parseChoice(3));
    const reason = DELAY_REASON_OPTIONS[reasonChoice - 1];

    if (
      delayMinutes === undefined ||
      reason === undefined ||
      steps.remainingTokens().length > 0
    ) {
      return makeUssdResponse(sessionId, 'END', t.invalidOption, lang);
    }

    const result = await reportDriverTripDelayOrCancel(driver.id, chosenTrip.id, {
      status: 'Delayed',
      reason,
      delayMinutes,
      channel: 'USSD',
    });

    const status = result.status as TripStatus;
    const newDep = result.estimatedDeparture ?? chosenTrip.plannedDeparture;
    return makeUssdResponse(
      sessionId,
      'END',
      t.tripDelayed({
        status,
        totalDelayMinutes: result.totalDelayMinutes,
        newDeparture: formatShortDateTimeEat(newDep),
        notificationsSent: result.notificationsSent,
      }),
      lang,
    );
  }

  const reasonChoice = steps.ask(t.chooseCancelReason, parseChoice(3));
  const reason = CANCEL_REASON_OPTIONS[reasonChoice - 1];
  if (reason === undefined) {
    return makeUssdResponse(sessionId, 'END', t.invalidOption, lang);
  }

  const routeLabel = `${chosenTrip.origin}->${chosenTrip.destination}`;
  const whenLabel = formatShortDateTimeEat(
    chosenTrip.estimatedDeparture ?? chosenTrip.plannedDeparture,
  );
  const confirmChoice = steps.ask(
    t.confirmCancel(routeLabel, whenLabel, chosenTrip.bookedSeats),
    parseChoice(2),
  );

  if (confirmChoice === 2) {
    return makeUssdResponse(sessionId, 'END', t.nothingChanged, lang);
  }

  if (steps.remainingTokens().length > 0) {
    return makeUssdResponse(sessionId, 'END', t.invalidOption, lang);
  }

  const result = await reportDriverTripDelayOrCancel(driver.id, chosenTrip.id, {
    status: 'Cancelled',
    reason,
    channel: 'USSD',
  });

  return makeUssdResponse(
    sessionId,
    'END',
    t.tripCancelled({
      status: result.status as TripStatus,
      notificationsSent: result.notificationsSent,
    }),
    lang,
  );
}

async function handleQueueAction(
  steps: UssdSteps,
  driver: { id: string; phone: string },
  sessionId: string,
  lang: LanguageCode,
  t: UssdMessages,
  now: Date,
): Promise<UssdResponsePayload> {
  const end = (text: string) => makeUssdResponse(sessionId, 'END', text, lang);
  if (steps.ask(t.chooseQueueAction, parseChoice(2)) === 2) {
    return handleMyQueueRequests(steps, driver, sessionId, lang, t, now);
  }

  const ownVehicles = await getDriverVehicles(driver.id);
  const blocked = await whyCannotDrive(driver.id, ownVehicles, t, now);
  if (blocked !== null) return end(blocked);

  const todayEat = getEthiopianDate(now);
  const dateStr = askDateFromMenu(
    steps,
    t.chooseDay,
    todayEat,
    addDaysToEthiopianDate(todayEat, 1),
    todayEat,
    t,
  );
  const demand = await getDriverDemand(driver.id, { date: dateStr });
  const queues = demand.corridors
    .flatMap((c) => [c.outbound, c.returnDirection])
    .flatMap((d) => (d.routeId && d.requestedSeats > 0 ? [{ ...d, routeId: d.routeId }] : []))
    // Not by size: that changes while the driver is still answering.
    .sort(
      (a, b) =>
        comparePlainText(a.origin, b.origin) ||
        comparePlainText(a.destination, b.destination) ||
        comparePlainText(a.routeId, b.routeId),
    );
  if (queues.length === 0) return end(t.noQueues);

  const queue = askPagedChoice(steps, queues, t.chooseQueue, t.more, (d, num) =>
    t.queueLine(num, d.origin, d.destination, d.requestedSeats),
  );
  const depDate = askDepartureTime(steps, dateStr, t, now);
  const vehicle = askVehicle(steps, ownVehicles, depDate, t, now);
  if (!vehicle) return end(t.noValidVehicle);

  const summary = [
    `${queue.origin} -> ${queue.destination} ${formatShortDateTimeEat(depDate)}`,
    `${vehicle.plateNo} (${vehicle.seatCapacity})`,
  ].join('\n');
  const prompt = t.confirmQueueRequest(summary, queue.requestedSeats);
  if (!askConfirmed(steps, prompt, summary, driver.phone, sessionId, now)) {
    return end(t.nothingChanged);
  }
  // Keys after the last answer mean the call had already ended: never act again.
  if (steps.remainingTokens().length > 0) return end(t.invalidOption);

  await createQueueRequest(driver.id, {
    routeId: queue.routeId,
    vehicleId: vehicle.id,
    plannedDeparture: depDate.toISOString(),
    channel: 'USSD',
  });
  return end(t.queueRequested(summary));
}

async function handleMyQueueRequests(
  steps: UssdSteps,
  driver: { id: string; phone: string },
  sessionId: string,
  lang: LanguageCode,
  t: UssdMessages,
  now: Date,
): Promise<UssdResponsePayload> {
  const end = (text: string) => makeUssdResponse(sessionId, 'END', text, lang);
  const coming = (await listDriverQueueRequests(driver.id))
    .filter((r) => r.status !== 'Cancelled' && new Date(r.plannedDeparture).getTime() > now.getTime())
    .sort(
      (a, b) =>
        comparePlainText(a.plannedDeparture, b.plannedDeparture) || comparePlainText(a.id, b.id),
    );
  if (coming.length === 0) return end(t.noQueueRequests);

  const describe = (r: (typeof coming)[number]) =>
    `${r.origin}->${r.destination} ${formatShortDateTimeEat(r.plannedDeparture)}`;
  const chosen = askPagedChoice(
    steps,
    coming,
    t.chooseQueueRequest,
    t.more,
    (r, num) => `${num}. ${describe(r)} | ${t.queueRequestStatuses[r.status]}`,
    DISPLAY_PAGE_SIZE,
  );
  if (chosen.status !== 'Pending') return end(t.errors.QUEUE_REQUEST_CLOSED);

  const line = describe(chosen);
  const prompt = t.confirmQueueCancel(line);
  if (!askConfirmed(steps, prompt, `cancel ${chosen.id}`, driver.phone, sessionId, now)) {
    return end(t.nothingChanged);
  }
  if (steps.remainingTokens().length > 0) return end(t.invalidOption);

  await cancelQueueRequest(driver.id, chosen.id, 'USSD');
  return end(t.queueRequestCancelled);
}

export async function runDriverMenu(params: RunDriverMenuParams): Promise<UssdResponsePayload> {
  const { driver, tokens, lang, sessionId } = params;
  const t = params.t ?? USSD_STRINGS[lang];
  const now = params.now ?? new Date();
  const sendSmsFn = params.sendSmsFn ?? sendSms;
  const formatAnnouncedSmsFn = params.formatAnnouncedSmsFn ?? formatDriverTripAnnouncedSms;

  const steps =
    tokens instanceof UssdSteps
      ? tokens.continueWith(ussdStepTexts(t))
      : new UssdSteps(tokens, ussdStepTexts(t));
  steps.markMenu();

  try {
    const action = steps.ask(t.driverMenu, parseChoice(5));

    if (action === 1) {
      return await handleDemandAction(steps, driver, sessionId, lang, t, now);
    }
    if (action === 2) {
      return await handleAnnounceAction(
        steps,
        driver,
        sessionId,
        lang,
        t,
        now,
        sendSmsFn,
        formatAnnouncedSmsFn,
      );
    }
    if (action === 3) {
      return await handleMyTripsAction(steps, driver, sessionId, lang, t, now);
    }
    if (action === 5) {
      return await handleQueueAction(steps, driver, sessionId, lang, t, now);
    }
    return await handleDelayOrCancelAction(steps, driver, sessionId, lang, t, now);
  } catch (err) {
    if (err instanceof UssdPrompt) {
      return makeUssdResponse(sessionId, 'CON', err.response, lang);
    }
    if (err instanceof UssdTooManyErrors) {
      return makeUssdResponse(sessionId, 'END', t.invalidOption, lang);
    }
    const translated = translateKnownUssdError(err, lang);
    if (translated !== null) {
      return makeUssdResponse(sessionId, 'END', translated, lang);
    }
    throw err;
  }
}
