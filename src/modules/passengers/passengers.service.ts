import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import { signAccessToken } from '../../utils/jwt.js';
import { decimalToNumber, Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import { toSafePassenger } from '../auth/auth.service.js';
import type {
  PassengerTripsQuery,
  RegisterPassengerInput,
  UpdatePassengerProfileInput,
} from './passengers.schema.js';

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
