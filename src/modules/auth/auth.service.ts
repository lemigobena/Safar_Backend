import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { signAccessToken } from '../../utils/jwt.js';
import type { LanguageCode, UserRole } from '../../utils/jwt.js';
import { Errors } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { LoginInput, UpdateLanguageInput } from './auth.schema.js';

export interface SafeDriverView {
  id: string;
  name: string;
  phone: string;
  preferredLang: LanguageCode;
  isActive: boolean;
  nationalId: string;
  licenseNo: string;
  licenseExpiry: Date;
  registeredByOperatorId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SafePassengerView {
  id: string;
  name: string;
  phone: string;
  preferredLang: LanguageCode;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface AuthAccountRecord {
  id: string;
  name: string;
  phone: string;
  passwordHash: string;
  preferredLang: LanguageCode;
  failedAttempts: number;
  lockedUntil: Date | null;
  isActive: boolean;
}

export function toSafeDriver(driver: {
  id: string;
  name: string;
  phone: string;
  preferredLang: LanguageCode;
  isActive: boolean;
  nationalId: string;
  licenseNo: string;
  licenseExpiry: Date;
  registeredByOperatorId: string;
  createdAt: Date;
  updatedAt: Date;
}): SafeDriverView {
  return {
    id: driver.id,
    name: driver.name,
    phone: driver.phone,
    preferredLang: driver.preferredLang,
    isActive: driver.isActive,
    nationalId: driver.nationalId,
    licenseNo: driver.licenseNo,
    licenseExpiry: driver.licenseExpiry,
    registeredByOperatorId: driver.registeredByOperatorId,
    createdAt: driver.createdAt,
    updatedAt: driver.updatedAt,
  };
}

export function toSafePassenger(passenger: {
  id: string;
  name: string;
  phone: string;
  preferredLang: LanguageCode;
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

// Fixed cost-10 bcrypt hash so unknown phone logins take comparable time to known accounts.
const DUMMY_PASSWORD_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

async function verifyAccountWithLockout<T extends AuthAccountRecord>(params: {
  account: T | null;
  role: 'DRIVER' | 'PASSENGER';
  entityType: 'Driver' | 'Passenger';
  password: string;
  channel: string;
  updateAttemptState: (
    id: string,
    patch: { failedAttempts: number; lockedUntil: Date | null; updatedAt: Date },
  ) => Promise<void>;
}): Promise<T> {
  const { account, role, entityType, password, channel, updateAttemptState } = params;
  if (!account) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid phone number or password');
  }

  const now = new Date();
  // Refused before a session exists, so the reason is the only trace of the attempt.
  const logBlocked = (reason: 'ACCOUNT_LOCKED' | 'ACCOUNT_DISABLED') =>
    logAudit({
      entityType,
      entityId: account.id,
      action: `${role}_LOGIN_BLOCKED`,
      newValue: { reason },
      actorId: account.id,
      actorRole: role,
      channel,
    });

  if (account.lockedUntil && account.lockedUntil.getTime() > now.getTime()) {
    await logBlocked('ACCOUNT_LOCKED');
    throw Errors.forbidden(
      'ACCOUNT_LOCKED',
      'Account temporarily locked due to too many failed attempts',
      {
        lockedUntil: account.lockedUntil.toISOString(),
        remainingSeconds: Math.ceil((account.lockedUntil.getTime() - now.getTime()) / 1000),
      },
    );
  }

  const hasExpiredLockout =
    account.lockedUntil !== null && account.lockedUntil.getTime() <= now.getTime();
  const baseFailedAttempts = hasExpiredLockout ? 0 : account.failedAttempts;

  const passwordValid = await bcrypt.compare(password, account.passwordHash);
  if (!passwordValid) {
    const nextFailedAttempts = baseFailedAttempts + 1;
    const shouldLock = nextFailedAttempts >= env.AUTH_MAX_FAILED_ATTEMPTS;
    const lockedUntil = shouldLock
      ? new Date(now.getTime() + env.AUTH_LOCKOUT_MINUTES * 60_000)
      : null;

    await updateAttemptState(account.id, {
      failedAttempts: nextFailedAttempts,
      lockedUntil,
      updatedAt: now,
    });

    await logAudit({
      entityType,
      entityId: account.id,
      action: shouldLock ? `${role}_LOGIN_LOCKED` : `${role}_LOGIN_FAILED`,
      oldValue: { failedAttempts: account.failedAttempts },
      newValue: {
        failedAttempts: nextFailedAttempts,
        lockedUntil: lockedUntil?.toISOString() ?? null,
      },
      actorId: account.id,
      actorRole: role,
      channel,
    });

    if (shouldLock) {
      throw Errors.forbidden(
        'ACCOUNT_LOCKED',
        'Account temporarily locked due to too many failed attempts',
        {
          lockedUntil: lockedUntil?.toISOString() ?? null,
          remainingSeconds: env.AUTH_LOCKOUT_MINUTES * 60,
        },
      );
    }

    throw Errors.unauthorized('INVALID_CREDENTIALS', 'Invalid phone number or password');
  }

  if (!account.isActive) {
    await logBlocked('ACCOUNT_DISABLED');
    throw Errors.forbidden(
      'ACCOUNT_DISABLED',
      `This ${entityType.toLowerCase()} account has been deactivated`,
    );
  }

  if (account.failedAttempts > 0 || account.lockedUntil !== null) {
    await updateAttemptState(account.id, {
      failedAttempts: 0,
      lockedUntil: null,
      updatedAt: now,
    });
  }

  await logAudit({
    entityType,
    entityId: account.id,
    action: `${role}_LOGGED_IN`,
    newValue: { channel },
    actorId: account.id,
    actorRole: role,
    channel,
  });

  return account;
}

export async function loginDriver(input: LoginInput) {
  const driver = await db.orm.public.Driver.where({ phone: input.phone }).first();

  const verified = await verifyAccountWithLockout({
    account: driver,
    role: 'DRIVER',
    entityType: 'Driver',
    password: input.password,
    channel: input.channel,
    updateAttemptState: async (id, patch) => {
      await db.orm.public.Driver.where({ id }).update(patch);
    },
  });

  const token = signAccessToken({
    sub: verified.id,
    role: 'DRIVER',
    phone: verified.phone,
    preferredLang: verified.preferredLang,
    name: verified.name,
  });

  return {
    token,
    role: 'DRIVER' as const,
    user: toSafeDriver(verified),
  };
}

export async function loginPassenger(input: LoginInput) {
  const passenger = await db.orm.public.Passenger.where({ phone: input.phone }).first();

  const verified = await verifyAccountWithLockout({
    account: passenger,
    role: 'PASSENGER',
    entityType: 'Passenger',
    password: input.password,
    channel: input.channel,
    updateAttemptState: async (id, patch) => {
      await db.orm.public.Passenger.where({ id }).update(patch);
    },
  });

  const token = signAccessToken({
    sub: verified.id,
    role: 'PASSENGER',
    phone: verified.phone,
    preferredLang: verified.preferredLang,
    name: verified.name,
  });

  return {
    token,
    role: 'PASSENGER' as const,
    user: toSafePassenger(verified),
  };
}

export async function loginByRole(input: LoginInput) {
  if (input.role === 'PASSENGER') {
    return loginPassenger(input);
  }
  if (input.role === 'DRIVER') {
    return loginDriver(input);
  }

  const driver = await db.orm.public.Driver.where({ phone: input.phone }).first();
  if (driver) {
    return loginDriver(input);
  }

  return loginPassenger(input);
}

export async function getAuthenticatedDriverProfile(userId: string) {
  const driver = await db.orm.public.Driver.where({ id: userId }).first();
  if (!driver) {
    throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
  }
  return toSafeDriver(driver);
}

export async function getAuthenticatedPassengerProfile(userId: string) {
  const passenger = await db.orm.public.Passenger.where({ id: userId }).first();
  if (!passenger) {
    throw Errors.notFound('PASSENGER_NOT_FOUND', 'Passenger account not found');
  }
  return toSafePassenger(passenger);
}

export async function updateAuthenticatedLanguage(
  userId: string,
  role: UserRole,
  input: UpdateLanguageInput,
) {
  const now = new Date();

  if (role === 'DRIVER') {
    const existing = await db.orm.public.Driver.where({ id: userId }).first();
    if (!existing) {
      throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
    }

    await db.orm.public.Driver.where({ id: userId }).update({
      preferredLang: input.preferredLang,
      updatedAt: now,
    });

    await logAudit({
      entityType: 'Driver',
      entityId: userId,
      action: 'DRIVER_LANGUAGE_UPDATED',
      oldValue: { preferredLang: existing.preferredLang },
      newValue: { preferredLang: input.preferredLang },
      actorId: userId,
      actorRole: 'DRIVER',
      channel: input.channel,
    });

    return {
      role: 'DRIVER' as const,
      user: toSafeDriver({
        ...existing,
        preferredLang: input.preferredLang,
        updatedAt: now,
      }),
    };
  }

  if (role === 'PASSENGER') {
    const existing = await db.orm.public.Passenger.where({ id: userId }).first();
    if (!existing) {
      throw Errors.notFound('PASSENGER_NOT_FOUND', 'Passenger account not found');
    }

    await db.orm.public.Passenger.where({ id: userId }).update({
      preferredLang: input.preferredLang,
      updatedAt: now,
    });

    await logAudit({
      entityType: 'Passenger',
      entityId: userId,
      action: 'PASSENGER_LANGUAGE_UPDATED',
      oldValue: { preferredLang: existing.preferredLang },
      newValue: { preferredLang: input.preferredLang },
      actorId: userId,
      actorRole: 'PASSENGER',
      channel: input.channel,
    });

    return {
      role: 'PASSENGER' as const,
      user: toSafePassenger({
        ...existing,
        preferredLang: input.preferredLang,
        updatedAt: now,
      }),
    };
  }

  throw Errors.forbidden(
    'ROLE_FORBIDDEN',
    `Language update via this endpoint is not configured for role ${role}`,
  );
}
