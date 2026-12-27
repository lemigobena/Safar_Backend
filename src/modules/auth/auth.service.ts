import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { signAccessToken } from '../../utils/jwt.js';
import { Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { DeveloperLoginInput, LoginInput } from './auth.schema.js';

export interface SafePassengerView {
  id: string;
  name: string;
  phone: string;
  preferredLang: 'EN' | 'AM' | 'AO';
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toSafePassenger(passenger: {
  id: string;
  name: string;
  phone: string;
  preferredLang: 'EN' | 'AM' | 'AO';
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SafePassengerView {
  return {
    id: passenger.id,
    name: passenger.name,
    phone: passenger.phone,
    preferredLang: passenger.preferredLang,
    isActive: passenger.isActive,
    createdAt: passenger.createdAt,
    updatedAt: passenger.updatedAt,
  };
}

export async function loginPassenger(input: LoginInput) {
  const passenger = await db.orm.public.Passenger.where({
    phone: input.phone,
  }).first();

  if (!passenger) {
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid phone number or password');
  }

  if (!passenger.isActive) {
    throw Errors.forbidden('ACCOUNT_DISABLED', 'This passenger account has been deactivated');
  }

  const now = new Date();
  if (passenger.lockedUntil && passenger.lockedUntil.getTime() > now.getTime()) {
    throw Errors.forbidden(
      'ACCOUNT_LOCKED',
      'Account temporarily locked due to too many failed attempts',
      { lockedUntil: passenger.lockedUntil.toISOString() },
    );
  }

  const passwordValid = await bcrypt.compare(input.password, passenger.passwordHash);
  if (!passwordValid) {
    const nextFailedAttempts = passenger.failedAttempts + 1;
    const shouldLock = nextFailedAttempts >= env.AUTH_MAX_FAILED_ATTEMPTS;
    const lockedUntil = shouldLock
      ? new Date(now.getTime() + env.AUTH_LOCKOUT_MINUTES * 60_000)
      : null;

    await db.orm.public.Passenger.where({ id: passenger.id }).update({
      failedAttempts: nextFailedAttempts,
      lockedUntil,
      updatedAt: now,
    });

    await logAudit({
      entityType: 'Passenger',
      entityId: passenger.id,
      action: shouldLock ? 'PASSENGER_LOGIN_LOCKED' : 'PASSENGER_LOGIN_FAILED',
      oldValue: { failedAttempts: passenger.failedAttempts },
      newValue: {
        failedAttempts: nextFailedAttempts,
        lockedUntil: lockedUntil?.toISOString() ?? null,
      },
      actorId: passenger.id,
      actorRole: 'PASSENGER',
      channel: input.channel,
    });

    if (shouldLock) {
      throw Errors.forbidden(
        'ACCOUNT_LOCKED',
        'Account temporarily locked due to too many failed attempts',
        { lockedUntil: lockedUntil?.toISOString() ?? null },
      );
    }

    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid phone number or password');
  }

  if (passenger.failedAttempts > 0 || passenger.lockedUntil !== null) {
    await db.orm.public.Passenger.where({ id: passenger.id }).update({
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });
  }

  const token = signAccessToken({
    sub: passenger.id,
    role: 'PASSENGER',
    phone: passenger.phone,
    preferredLang: passenger.preferredLang,
    name: passenger.name,
  });

  await logAudit({
    entityType: 'Passenger',
    entityId: passenger.id,
    action: 'PASSENGER_LOGGED_IN',
    newValue: { channel: input.channel },
    actorId: passenger.id,
    actorRole: 'PASSENGER',
    channel: input.channel,
  });

  return {
    token,
    role: 'PASSENGER' as const,
    user: toSafePassenger(passenger),
  };
}

export async function getAuthenticatedPassengerProfile(userId: string) {
  const passenger = await db.orm.public.Passenger.where({ id: userId }).first();
  if (!passenger) {
    throw Errors.notFound('PASSENGER_NOT_FOUND', 'Passenger account not found');
  }
  return toSafePassenger(passenger);
}

export interface SafeDeveloperView {
  id: string;
  name: string;
  email: string;
  phone: string;
  preferredLang: 'EN' | 'AM' | 'AO';
  readOnlyAccess: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toSafeDeveloper(dev: {
  id: string;
  name: string;
  email: string;
  phone: string;
  preferredLang: 'EN' | 'AM' | 'AO';
  readOnlyAccess: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): SafeDeveloperView {
  return {
    id: dev.id,
    name: dev.name,
    email: dev.email,
    phone: dev.phone,
    preferredLang: dev.preferredLang,
    readOnlyAccess: dev.readOnlyAccess,
    isActive: dev.isActive,
    createdAt: dev.createdAt,
    updatedAt: dev.updatedAt,
  };
}

export async function loginDeveloper(input: DeveloperLoginInput) {
  const developer = await db.orm.public.Developer.where({
    email: input.email,
  }).first();

  if (!developer) {
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
  }

  if (!developer.isActive) {
    throw Errors.forbidden('ACCOUNT_DISABLED', 'This developer account has been deactivated');
  }

  const now = new Date();
  if (developer.lockedUntil && developer.lockedUntil.getTime() > now.getTime()) {
    throw Errors.forbidden(
      'ACCOUNT_LOCKED',
      'Account temporarily locked due to too many failed attempts',
      { lockedUntil: developer.lockedUntil.toISOString() },
    );
  }

  const passwordValid = await bcrypt.compare(input.password, developer.passwordHash);
  if (!passwordValid) {
    const nextFailedAttempts = developer.failedAttempts + 1;
    const shouldLock = nextFailedAttempts >= env.AUTH_MAX_FAILED_ATTEMPTS;
    const lockedUntil = shouldLock
      ? new Date(now.getTime() + env.AUTH_LOCKOUT_MINUTES * 60_000)
      : null;

    await db.orm.public.Developer.where({ id: developer.id }).update({
      failedAttempts: nextFailedAttempts,
      lockedUntil,
      updatedAt: now,
    });

    await logAudit({
      entityType: 'Developer',
      entityId: developer.id,
      action: shouldLock ? 'DEVELOPER_LOGIN_LOCKED' : 'DEVELOPER_LOGIN_FAILED',
      oldValue: { failedAttempts: developer.failedAttempts },
      newValue: {
        failedAttempts: nextFailedAttempts,
        lockedUntil: lockedUntil?.toISOString() ?? null,
      },
      actorId: developer.id,
      actorRole: 'DEVELOPER',
      channel: input.channel,
    });

    if (shouldLock) {
      throw Errors.forbidden(
        'ACCOUNT_LOCKED',
        'Account temporarily locked due to too many failed attempts',
        { lockedUntil: lockedUntil?.toISOString() ?? null },
      );
    }

    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid email or password');
  }

  if (developer.failedAttempts > 0 || developer.lockedUntil !== null) {
    await db.orm.public.Developer.where({ id: developer.id }).update({
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });
  }

  const token = signAccessToken({
    sub: developer.id,
    role: 'DEVELOPER',
    phone: developer.phone,
    preferredLang: developer.preferredLang,
    name: developer.name,
  });

  await logAudit({
    entityType: 'Developer',
    entityId: developer.id,
    action: 'DEVELOPER_LOGGED_IN',
    newValue: { channel: input.channel, email: developer.email },
    actorId: developer.id,
    actorRole: 'DEVELOPER',
    channel: input.channel,
  });

  return {
    token,
    role: 'DEVELOPER' as const,
    user: toSafeDeveloper(developer),
  };
}

export async function getAuthenticatedDeveloperProfile(userId: string) {
  const developer = await db.orm.public.Developer.where({ id: userId }).first();
  if (!developer) {
    throw Errors.notFound('DEVELOPER_NOT_FOUND', 'Developer account not found');
  }
  return toSafeDeveloper(developer);
}
