import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import {
  addDaysToEthiopianDate,
  ethiopianDateHourToInstant,
  getEthiopianDate,
  getEthiopianDayBounds,
  getEthiopianHour,
  getEthiopianWindowSlot,
  isValidEthiopianDate,
} from '../../utils/ethiopianTime.js';
import { signAccessToken, signQrTicket, verifyQrTicket } from '../../utils/jwt.js';
import type { SignedQrResult } from '../../utils/jwt.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { publishDemandChanged } from '../../realtime/liveEvents.js';
import { logAudit } from '../audit/audit.service.js';
import { toSafePassenger } from '../auth/auth.service.js';
import type {
  CreateTripRequestInput,
  PassengerDemandQuery,
  PassengerTicketsQuery,
  PassengerTripsQuery,
  RegisterPassengerInput,
  UpdatePassengerProfileInput,
} from './passengers.schema.js';

export const MAX_TRIP_REQUEST_DAYS_AHEAD = 2;

const BOOKABLE_TRIP_STATUSES = new Set(['Announced', 'Boarding', 'Delayed']);

export interface PassengerTripSummary {
  id: string;
  routeId: string;
  origin: string;
  destination: string;
  originStation: {
    id: string;
    name: string;
    city: string;
  };
  destinationStation: {
    id: string;
    name: string;
    city: string;
  };
  departureTime: string;
  plannedDeparture: string;
  plateNo: string;
  fareEtb: number;
  distanceKm: number | null;
  availableSeats: number;
  capacity: number;
  status: string;
  isFlagged: boolean;
}

export async function registerPassenger(input: RegisterPassengerInput) {
  const existing = await db.orm.public.Passenger.where({
    phone: input.phone,
  }).first();

  if (existing) {
    throw Errors.conflict(
      'PHONE_ALREADY_REGISTERED',
      'A passenger account with this phone number already exists',
    );
  }

  const passwordHash = await bcrypt.hash(input.password, 10);

  const passenger = await db.transaction(async (tx) => {
    const created = await tx.orm.public.Passenger.create({
      name: input.name,
      phone: input.phone,
      passwordHash,
      preferredLang: input.preferredLang,
      updatedAt: new Date(),
    });

    await logAudit(
      {
        entityType: 'Passenger',
        entityId: created.id,
        action: 'PASSENGER_REGISTERED',
        newValue: {
          name: created.name,
          phone: created.phone,
          preferredLang: created.preferredLang,
        },
        actorId: created.id,
        actorRole: 'PASSENGER',
        channel: input.channel,
      },
      tx,
    );

    return created;
  });

  const token = signAccessToken({
    sub: passenger.id,
    role: 'PASSENGER',
    phone: passenger.phone,
    preferredLang: passenger.preferredLang,
    name: passenger.name,
  });

  return {
    token,
    role: 'PASSENGER' as const,
    passenger: toSafePassenger(passenger),
  };
}

export async function searchPassengerTrips(query: PassengerTripsQuery) {
  const now = new Date();
  const originFilter = query.origin?.toLowerCase();
  const destinationFilter = query.destination?.toLowerCase();

  let dayStart: Date | null = null;
  let dayEnd: Date | null = null;
  if (query.date) {
    dayStart = new Date(`${query.date}T00:00:00.000Z`);
    dayEnd = new Date(`${query.date}T23:59:59.999Z`);
  }

  const trips = await db.orm.public.Trip.include('route', (r) =>
    r.include('originStation').include('destinationStation'),
  )
    .include('vehicle')
    .include('reservations')
    .orderBy((t) => t.plannedDeparture.asc())
    .all();

  const matching: PassengerTripSummary[] = [];

  for (const trip of trips) {
    if (!BOOKABLE_TRIP_STATUSES.has(trip.status)) continue;
    const route = trip.route;
    if (!route || !route.isActive) continue;

    if (dayStart && dayEnd) {
      const ts = trip.plannedDeparture.getTime();
      if (ts < dayStart.getTime() || ts > dayEnd.getTime()) continue;
    }

    const originStation = route.originStation;
    const destinationStation = route.destinationStation;
    if (!originStation || !destinationStation || !trip.vehicle) continue;

    if (originFilter) {
      const originMatches =
        originStation.city.toLowerCase().includes(originFilter) ||
        originStation.name.toLowerCase().includes(originFilter);
      if (!originMatches) continue;
    }

    if (destinationFilter) {
      const destMatches =
        destinationStation.city.toLowerCase().includes(destinationFilter) ||
        destinationStation.name.toLowerCase().includes(destinationFilter);
      if (!destMatches) continue;
    }

    let occupiedSeats = 0;
    for (const res of trip.reservations) {
      if (res.status === 'Confirmed') {
        occupiedSeats += 1;
      } else if (
        res.status === 'Locked' &&
        res.lockedUntil !== null &&
        res.lockedUntil.getTime() > now.getTime()
      ) {
        occupiedSeats += 1;
      }
    }

    const capacity = trip.vehicle.seatCapacity;
    const availableSeats = Math.max(0, capacity - occupiedSeats);
    const isoDeparture = trip.plannedDeparture.toISOString();

    matching.push({
      id: trip.id,
      routeId: trip.routeId,
      origin: originStation.city,
      destination: destinationStation.city,
      originStation: {
        id: originStation.id,
        name: originStation.name,
        city: originStation.city,
      },
      destinationStation: {
        id: destinationStation.id,
        name: destinationStation.name,
        city: destinationStation.city,
      },
      departureTime: isoDeparture,
      plannedDeparture: isoDeparture,
      plateNo: trip.vehicle.plateNo,
      fareEtb: decimalToNumber(route.officialFare),
      distanceKm: route.distanceKm,
      availableSeats,
      capacity,
      status: trip.status,
      isFlagged: trip.isFlagged,
    });
  }

  const total = matching.length;
  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  const offset = (query.page - 1) * query.limit;
  const items = matching.slice(offset, offset + query.limit);

  return {
    items,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages,
    },
  };
}

export async function getPassengerProfile(passengerId: string) {
  const passenger = await db.orm.public.Passenger.where({
    id: passengerId,
  }).first();

  if (!passenger) {
    throw Errors.notFound('PASSENGER_NOT_FOUND', 'Passenger account not found');
  }

  return toSafePassenger(passenger);
}

export async function updatePassengerProfile(
  passengerId: string,
  input: UpdatePassengerProfileInput,
) {
  const updated = await db.transaction(async (tx) => {
    const existing = await tx.orm.public.Passenger.where({
      id: passengerId,
    }).first();

    if (!existing) {
      throw Errors.notFound('PASSENGER_NOT_FOUND', 'Passenger account not found');
    }

    const patch: {
      name?: string;
      preferredLang?: 'EN' | 'AM' | 'AO';
      updatedAt: Date;
    } = {
      updatedAt: new Date(),
    };

    if (input.name !== undefined) {
      patch.name = input.name;
    }
    if (input.preferredLang !== undefined) {
      patch.preferredLang = input.preferredLang;
    }

    const saved = await tx.orm.public.Passenger.where({
      id: passengerId,
    }).update(patch);

    if (!saved) {
      throw Errors.notFound('PASSENGER_NOT_FOUND', 'Passenger account not found');
    }

    await logAudit(
      {
        entityType: 'Passenger',
        entityId: passengerId,
        action: 'PASSENGER_PROFILE_UPDATED',
        oldValue: {
          name: existing.name,
          preferredLang: existing.preferredLang,
        },
        newValue: {
          name: saved.name,
          preferredLang: saved.preferredLang,
        },
        actorId: passengerId,
        actorRole: 'PASSENGER',
        channel: 'Mobile',
      },
      tx,
    );

    return saved;
  });

  return toSafePassenger(updated);
}

export interface PassengerTicketView {
  reservationId: string;
  bookingCode: string;
  tripId: string;
  route: string;
  origin: string;
  destination: string;
  plannedDeparture: string;
  plateNo: string;
  seatNo: number;
  amountEtb: number;
  status: string;
  channel: string;
  lockedUntil: string | null;
  payment: {
    id: string;
    txRef: string | null;
    method: string;
    status: string;
    amountEtb: number;
  } | null;
  qr: SignedQrResult | null;
}

export async function getPassengerTickets(
  passengerId: string,
  query: PassengerTicketsQuery,
): Promise<PassengerTicketView[]> {
  const reservations = await db.orm.public.Reservation.where({
    passengerId,
  })
    .include('trip', (t) =>
      t
        .include('route', (r) =>
          r.include('originStation').include('destinationStation'),
        )
        .include('vehicle'),
    )
    .include('payment')
    .orderBy((r) => r.createdAt.desc())
    .all();

  const tickets: PassengerTicketView[] = [];

  for (const res of reservations) {
    if (query.status === 'confirmed' && res.status !== 'Confirmed') {
      continue;
    }

    const trip = res.trip;
    const route = trip?.route;
    const origin = route?.originStation?.city ?? '';
    const destination = route?.destinationStation?.city ?? '';
    const officialFare = route ? decimalToNumber(route.officialFare) : 0;
    const paymentAmount = res.payment ? decimalToNumber(res.payment.amount) : officialFare;

    const qr =
      res.status === 'Confirmed'
        ? signQrTicket({
            v: 1,
            bookingCode: res.bookingCode,
            reservationId: res.id,
            tripId: res.tripId,
            seatNo: res.seatNo,
            passengerId: res.passengerId,
            status: res.status,
            issuedAt: res.updatedAt.toISOString(),
          })
        : null;

    tickets.push({
      reservationId: res.id,
      bookingCode: res.bookingCode,
      tripId: res.tripId,
      route: origin && destination ? `${origin} - ${destination}` : '',
      origin,
      destination,
      plannedDeparture: trip?.plannedDeparture.toISOString() ?? '',
      plateNo: trip?.vehicle?.plateNo ?? '',
      seatNo: res.seatNo,
      amountEtb: paymentAmount,
      status: res.status,
      channel: res.channel,
      lockedUntil: res.lockedUntil?.toISOString() ?? null,
      payment: res.payment
        ? {
            id: res.payment.id,
            txRef: res.payment.txRef,
            method: res.payment.method,
            status: res.payment.status,
            amountEtb: decimalToNumber(res.payment.amount),
          }
        : null,
      qr,
    });
  }

  return tickets;
}

export async function verifyPassengerTicketQr(token: string) {
  const verified = verifyQrTicket(token);
  if (!verified.valid || !verified.payload) {
    return {
      valid: false,
      reason: 'INVALID_OR_TAMPERED_SIGNATURE',
      ticket: null,
    };
  }

  const reservation = await db.orm.public.Reservation.where({
    id: verified.payload.reservationId,
  })
    .include('payment')
    .first();

  if (!reservation) {
    return {
      valid: false,
      reason: 'RESERVATION_NOT_FOUND',
      ticket: null,
    };
  }

  if (reservation.bookingCode !== verified.payload.bookingCode) {
    return {
      valid: false,
      reason: 'TICKET_PAYLOAD_MISMATCH',
      ticket: null,
    };
  }

  if (reservation.status !== 'Confirmed') {
    return {
      valid: false,
      reason: `RESERVATION_NOT_CONFIRMED_${reservation.status.toUpperCase()}`,
      ticket: {
        bookingCode: reservation.bookingCode,
        status: reservation.status,
        seatNo: reservation.seatNo,
      },
    };
  }

  return {
    valid: true,
    reason: null,
    ticket: {
      reservationId: reservation.id,
      bookingCode: reservation.bookingCode,
      tripId: reservation.tripId,
      seatNo: reservation.seatNo,
      status: reservation.status,
      paymentStatus: reservation.payment?.status ?? null,
      issuedAt: verified.payload.issuedAt,
    },
  };
}

export async function listActivePassengerRoutes() {
  const routes = await db.orm.public.Route.where({ isActive: true })
    .include('originStation')
    .include('destinationStation')
    .all();

  return routes
    .map((route) => ({
      id: route.id,
      origin: route.originStation?.city ?? '',
      destination: route.destinationStation?.city ?? '',
      originStation: route.originStation
        ? {
            id: route.originStation.id,
            name: route.originStation.name,
            city: route.originStation.city,
          }
        : null,
      destinationStation: route.destinationStation
        ? {
            id: route.destinationStation.id,
            name: route.destinationStation.name,
            city: route.destinationStation.city,
          }
        : null,
      fareEtb: decimalToNumber(route.officialFare),
      distanceKm: route.distanceKm,
    }))
    .sort((a, b) =>
      `${a.origin}-${a.destination}`.localeCompare(`${b.origin}-${b.destination}`),
    );
}

export async function createPassengerTripRequest(
  passengerId: string,
  input: CreateTripRequestInput,
) {
  const now = new Date();
  const isBareDate = /^\d{4}-\d{2}-\d{2}$/.test(input.requestedDate);
  let targetDateEat: string;
  let windowStartHour: number;

  if (isBareDate) {
    if (!isValidEthiopianDate(input.requestedDate)) {
      throw Errors.badRequest('INVALID_REQUEST_DATE', 'requestedDate is invalid');
    }
    targetDateEat = input.requestedDate;
    windowStartHour = input.timeWindow ? Number(input.timeWindow.slice(0, 2)) : 0;
  } else {
    const parsedInstant = new Date(input.requestedDate);
    if (Number.isNaN(parsedInstant.getTime())) {
      throw Errors.badRequest('INVALID_REQUEST_DATE', 'requestedDate is invalid');
    }
    targetDateEat = getEthiopianDate(parsedInstant);
    windowStartHour = input.timeWindow
      ? Number(input.timeWindow.slice(0, 2))
      : Math.floor(getEthiopianHour(parsedInstant) / 2) * 2;
  }

  const todayEat = getEthiopianDate(now);
  const maxDateEat = addDaysToEthiopianDate(todayEat, MAX_TRIP_REQUEST_DAYS_AHEAD);

  if (targetDateEat < todayEat) {
    throw Errors.badRequest(
      'INVALID_REQUEST_DATE',
      'requestedDate cannot be in the past',
    );
  }

  if (targetDateEat > maxDateEat) {
    throw Errors.badRequest(
      'INVALID_REQUEST_DATE',
      `Trip requests can only be made up to ${MAX_TRIP_REQUEST_DAYS_AHEAD} days in advance`,
      { todayEat, maxDateEat, maxDaysAhead: MAX_TRIP_REQUEST_DAYS_AHEAD },
    );
  }

  const parsedDate = ethiopianDateHourToInstant(targetDateEat, windowStartHour, 0);
  const timeWindow = getEthiopianWindowSlot(parsedDate);

  if (input.timeWindow) {
    const windowEndHour = windowStartHour + 2;
    const windowEnd =
      windowEndHour === 24
        ? ethiopianDateHourToInstant(addDaysToEthiopianDate(targetDateEat, 1), 0, 0)
        : ethiopianDateHourToInstant(targetDateEat, windowEndHour, 0);

    if (windowEnd.getTime() <= now.getTime()) {
      throw Errors.badRequest(
        'INVALID_TIME_WINDOW',
        'Selected 2-hour time window has already passed for today',
        { requestedDate: targetDateEat, timeWindow: timeWindow.key },
      );
    }
  }

  const request = await db.transaction(async (tx) => {
    const route = await tx.orm.public.Route.where({ id: input.routeId })
      .include('originStation')
      .include('destinationStation')
      .first();

    if (!route) {
      throw Errors.notFound('ROUTE_NOT_FOUND', 'Route not found');
    }

    if (!route.isActive) {
      throw Errors.conflict('ROUTE_INACTIVE', 'This route is currently inactive');
    }

    const created = await tx.orm.public.TripRequest.create({
      passengerId,
      routeId: route.id,
      requestedDate: parsedDate,
      seatsRequested: input.seatsRequested,
      channel: input.channel,
    });

    await logAudit(
      {
        entityType: 'TripRequest',
        entityId: created.id,
        action: 'TRIP_REQUEST_CREATED',
        newValue: {
          routeId: route.id,
          requestedDate: parsedDate.toISOString(),
          requestedDateEat: targetDateEat,
          timeWindow: timeWindow.key,
          seatsRequested: created.seatsRequested,
          channel: created.channel,
        },
        actorId: passengerId,
        actorRole: 'PASSENGER',
        channel: created.channel,
      },
      tx,
    );

    return {
      id: created.id,
      passengerId: created.passengerId,
      routeId: created.routeId,
      origin: route.originStation?.city ?? '',
      destination: route.destinationStation?.city ?? '',
      fareEtb: decimalToNumber(route.officialFare),
      requestedDate: created.requestedDate.toISOString(),
      requestedDateEat: targetDateEat,
      timeWindow,
      seatsRequested: created.seatsRequested,
      channel: created.channel,
      status: 'Pending' as const,
      createdAt: created.createdAt.toISOString(),
    };
  });
  publishDemandChanged(request.routeId);
  return request;
}

export async function listPassengerTripRequests(passengerId: string) {
  const requests = await db.orm.public.TripRequest.where({ passengerId })
    .include('route', (r) =>
      r.include('originStation').include('destinationStation'),
    )
    .orderBy((tr) => tr.createdAt.desc())
    .all();

  return requests.map((req) => ({
    id: req.id,
    passengerId: req.passengerId,
    routeId: req.routeId,
    origin: req.route?.originStation?.city ?? '',
    destination: req.route?.destinationStation?.city ?? '',
    fareEtb: req.route ? decimalToNumber(req.route.officialFare) : 0,
    requestedDate: req.requestedDate.toISOString(),
    requestedDateEat: getEthiopianDate(req.requestedDate),
    timeWindow: getEthiopianWindowSlot(req.requestedDate),
    seatsRequested: req.seatsRequested,
    channel: req.channel,
    status: 'Pending' as const,
    createdAt: req.createdAt.toISOString(),
  }));
}

export interface PassengerDemandSummaryItem {
  routeId: string;
  origin: string;
  destination: string;
  originStation: { id: string; name: string; city: string };
  destinationStation: { id: string; name: string; city: string };
  fareEtb: number;
  dateEat: string;
  timeWindow: { key: string; label: string };
  requestCount: number;
  totalSeatsRequested: number;
}

/**
 * Returns anonymized aggregate passenger demand grouped by route, Ethiopian day,
 * and 2-hour EAT time window across the active demand horizon (today..+2 days).
 */
export async function listPassengerDemandSummary(
  query: PassengerDemandQuery,
): Promise<PassengerDemandSummaryItem[]> {
  const now = new Date();
  const todayEat = getEthiopianDate(now);
  const maxDateEat = addDaysToEthiopianDate(todayEat, MAX_TRIP_REQUEST_DAYS_AHEAD);

  if (query.date && !isValidEthiopianDate(query.date)) {
    throw Errors.badRequest('INVALID_REQUEST_DATE', 'date is not a valid calendar date');
  }

  const rangeStart = query.date
    ? getEthiopianDayBounds(query.date).start
    : getEthiopianDayBounds(todayEat).start;
  const rangeEnd = query.date
    ? getEthiopianDayBounds(query.date).end
    : getEthiopianDayBounds(maxDateEat).end;

  let dbQuery = db.orm.public.TripRequest.where((tr) => tr.requestedDate.gte(rangeStart)).where(
    (tr) => tr.requestedDate.lt(rangeEnd),
  );
  if (query.routeId) {
    dbQuery = dbQuery.where({ routeId: query.routeId });
  }

  const requests = await dbQuery
    .include('route', (r) => r.include('originStation').include('destinationStation'))
    .orderBy([(tr) => tr.createdAt.asc(), (tr) => tr.id.asc()])
    .all();

  const originFilter = query.origin?.toLowerCase();
  const destinationFilter = query.destination?.toLowerCase();
  const grouped = new Map<string, PassengerDemandSummaryItem>();

  for (const req of requests) {
    const route = req.route;
    const originStation = route?.originStation;
    const destinationStation = route?.destinationStation;
    if (!route || !route.isActive || !originStation || !destinationStation) continue;

    if (originFilter) {
      const ok =
        originStation.city.toLowerCase().includes(originFilter) ||
        originStation.name.toLowerCase().includes(originFilter);
      if (!ok) continue;
    }

    if (destinationFilter) {
      const ok =
        destinationStation.city.toLowerCase().includes(destinationFilter) ||
        destinationStation.name.toLowerCase().includes(destinationFilter);
      if (!ok) continue;
    }

    const dateEat = getEthiopianDate(req.requestedDate);
    const timeWindow = getEthiopianWindowSlot(req.requestedDate);
    if (query.timeWindow && timeWindow.key !== query.timeWindow) continue;

    const key = `${route.id}:${dateEat}:${timeWindow.key}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.requestCount += 1;
      existing.totalSeatsRequested += req.seatsRequested;
    } else {
      grouped.set(key, {
        routeId: route.id,
        origin: originStation.city,
        destination: destinationStation.city,
        originStation: {
          id: originStation.id,
          name: originStation.name,
          city: originStation.city,
        },
        destinationStation: {
          id: destinationStation.id,
          name: destinationStation.name,
          city: destinationStation.city,
        },
        fareEtb: decimalToNumber(route.officialFare),
        dateEat,
        timeWindow,
        requestCount: 1,
        totalSeatsRequested: req.seatsRequested,
      });
    }
  }

  return [...grouped.values()].sort((a, b) => {
    const dateCmp = a.dateEat.localeCompare(b.dateEat);
    if (dateCmp !== 0) return dateCmp;
    const winCmp = a.timeWindow.key.localeCompare(b.timeWindow.key);
    if (winCmp !== 0) return winCmp;
    return b.totalSeatsRequested - a.totalSeatsRequested;
  });
}
