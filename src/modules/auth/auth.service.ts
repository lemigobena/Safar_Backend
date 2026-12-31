import bcrypt from 'bcryptjs';
import { db } from '../../config/db.js';
import { env } from '../../config/env.js';
import { signAccessToken } from '../../utils/jwt.js';
import type { LanguageCode, UserRole } from '../../utils/jwt.js';
import { Errors, normalizeEthiopianPhone } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type {
  ChangePinInput,
  DeveloperLoginInput,
  FederalLoginInput,
  PhoneLoginInput,
  RegionalLoginInput,
  StationLoginInput,
  UpdateLanguageInput,
} from './auth.schema.js';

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

export interface SafeDeveloperView {
  id: string;
  name: string;
  email: string;
  phone: string;
  preferredLang: LanguageCode;
  readOnlyAccess: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface SafeRegionalManagerView {
  userId: string;
  name: string;
  phone: string;
  email: string;
  roleId: string;
  scopeLevel: 'REGIONAL';
  jurisdictionId: string;
  regionName: string;
  regionShort: string;
  preferredLang: LanguageCode;
  status: 'Active' | 'Locked' | 'Deactivated';
}

export async function toSafeRegionalManager(rm: {
  id: string;
  name: string;
  phone: string;
  email: string;
  preferredLang: LanguageCode;
  isActive: boolean;
  lockedUntil: Date | null;
  regionId: string;
}): Promise<SafeRegionalManagerView> {
  const region = await db.orm.public.Region.where({ id: rm.regionId }).first();
  const regionShort = region?.name ?? 'Region';
  const regionName = regionShort.endsWith('Region') ? regionShort : `${regionShort} Region`;
  const isLocked = rm.lockedUntil !== null && rm.lockedUntil.getTime() > Date.now();
  return {
    userId: rm.id,
    name: rm.name,
    phone: rm.phone,
    email: rm.email,
    roleId: 'role-regional-manager',
    scopeLevel: 'REGIONAL',
    jurisdictionId: rm.regionId,
    regionName,
    regionShort,
    preferredLang: rm.preferredLang,
    status: !rm.isActive ? 'Deactivated' : isLocked ? 'Locked' : 'Active',
  };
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

export function toSafeDeveloper(dev: {
  id: string;
  name: string;
  email: string;
  phone: string;
  preferredLang: LanguageCode;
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

// Fixed cost-10 bcrypt hash so unknown account logins take comparable time to known accounts.
const DUMMY_PASSWORD_HASH =
  '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

async function verifyAccountWithLockout<T extends AuthAccountRecord>(params: {
  account: T | null;
  role: 'DRIVER' | 'PASSENGER' | 'DEVELOPER' | 'REGIONAL_MANAGER' | 'FEDERAL_MANAGER' | 'STATION_MANAGER' | 'STATION_OPERATOR';
  entityType: 'Driver' | 'Passenger' | 'Developer' | 'RegionalManager' | 'FederalManager' | 'StationManager' | 'StationOperator';
  password: string;
  channel: string;
  invalidMessage: string;
  loginAuditExtra?: Record<string, unknown> | undefined;
  updateAttemptState: (
    id: string,
    patch: { failedAttempts: number; lockedUntil: Date | null; updatedAt: Date },
  ) => Promise<void>;
}): Promise<T> {
  const {
    account,
    role,
    entityType,
    password,
    channel,
    invalidMessage,
    loginAuditExtra,
    updateAttemptState,
  } = params;

  if (!account) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw Errors.unauthorized('INVALID_CREDENTIALS', invalidMessage);
  }

  const now = new Date();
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

    throw Errors.unauthorized('INVALID_CREDENTIALS', invalidMessage);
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
    newValue: { channel, ...(loginAuditExtra ?? {}) },
    actorId: account.id,
    actorRole: role,
    channel,
  });

  return account;
}

export async function loginDriver(input: PhoneLoginInput) {
  const driver = await db.orm.public.Driver.where({ phone: input.phone }).first();

  const verified = await verifyAccountWithLockout({
    account: driver,
    role: 'DRIVER',
    entityType: 'Driver',
    password: input.password,
    channel: input.channel,
    invalidMessage: 'Invalid phone number or password',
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

export async function loginPassenger(input: PhoneLoginInput) {
  const passenger = await db.orm.public.Passenger.where({ phone: input.phone }).first();

  const verified = await verifyAccountWithLockout({
    account: passenger,
    role: 'PASSENGER',
    entityType: 'Passenger',
    password: input.password,
    channel: input.channel,
    invalidMessage: 'Invalid phone number or password',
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

export async function loginDeveloper(input: DeveloperLoginInput) {
  const developer = await db.orm.public.Developer.where({ email: input.email }).first();

  const verified = await verifyAccountWithLockout({
    account: developer,
    role: 'DEVELOPER',
    entityType: 'Developer',
    password: input.password,
    channel: input.channel,
    invalidMessage: 'Invalid email or password',
    loginAuditExtra: developer ? { email: developer.email } : undefined,
    updateAttemptState: async (id, patch) => {
      await db.orm.public.Developer.where({ id }).update(patch);
    },
  });

  const token = signAccessToken({
    sub: verified.id,
    role: 'DEVELOPER',
    phone: verified.phone,
    preferredLang: verified.preferredLang,
    name: verified.name,
  });

  return {
    token,
    role: 'DEVELOPER' as const,
    user: toSafeDeveloper(verified),
  };
}

export interface SafeFederalManagerView {
  id: string;
  name: string;
  email: string;
  phone: string;
  preferredLang: LanguageCode;
}

function toSafeFederalManager(fm: SafeFederalManagerView): SafeFederalManagerView {
  return { id: fm.id, name: fm.name, email: fm.email, phone: fm.phone, preferredLang: fm.preferredLang };
}

export async function loginFederalManager(input: FederalLoginInput) {
  const verified = await verifyAccountWithLockout({
    account: await db.orm.public.FederalManager.where({ email: input.email }).first(),
    role: 'FEDERAL_MANAGER',
    entityType: 'FederalManager',
    password: input.password,
    channel: input.channel,
    invalidMessage: 'Invalid email or password',
    updateAttemptState: async (id, patch) => {
      await db.orm.public.FederalManager.where({ id }).update(patch);
    },
  });

  const token = signAccessToken({
    sub: verified.id,
    role: 'FEDERAL_MANAGER',
    phone: verified.phone,
    email: verified.email,
    preferredLang: verified.preferredLang,
    name: verified.name,
  });

  return { token, role: 'FEDERAL_MANAGER' as const, user: toSafeFederalManager(verified) };
}

export async function getAuthenticatedFederalManagerProfile(userId: string) {
  const fm = await db.orm.public.FederalManager.where({ id: userId }).first();
  if (!fm) {
    throw Errors.notFound('FEDERAL_MANAGER_NOT_FOUND', 'Federal manager account not found');
  }
  return toSafeFederalManager(fm);
}

export async function loginRegionalManager(input: RegionalLoginInput) {
  const trimmed = input.identifier.trim();
  const rm = trimmed.includes('@')
    ? await db.orm.public.RegionalManager.where({ email: trimmed.toLowerCase() }).first()
    : await db.orm.public.RegionalManager.where({ phone: trimmed }).first();

  const verified = await verifyAccountWithLockout({
    account: rm,
    role: 'REGIONAL_MANAGER',
    entityType: 'RegionalManager',
    password: input.password,
    channel: input.channel,
    invalidMessage: 'Invalid email/phone or password',
    loginAuditExtra: rm ? { email: rm.email, regionId: rm.regionId } : undefined,
    updateAttemptState: async (id, patch) => {
      await db.orm.public.RegionalManager.where({ id }).update(patch);
    },
  });

  const token = signAccessToken({
    sub: verified.id,
    role: 'REGIONAL_MANAGER',
    phone: verified.phone,
    email: verified.email,
    regionId: verified.regionId,
    preferredLang: verified.preferredLang,
    name: verified.name,
  });

  return {
    token,
    role: 'REGIONAL_MANAGER' as const,
    user: await toSafeRegionalManager(verified),
  };
}

export async function getAuthenticatedRegionalManagerProfile(userId: string) {
  const rm = await db.orm.public.RegionalManager.where({ id: userId }).first();
  if (!rm) {
    throw Errors.notFound('REGIONAL_MANAGER_NOT_FOUND', 'Regional manager account not found');
  }
  return toSafeRegionalManager(rm);
}

export async function loginByRole(input: PhoneLoginInput) {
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

export async function getAuthenticatedDeveloperProfile(userId: string) {
  const developer = await db.orm.public.Developer.where({ id: userId }).first();
  if (!developer) {
    throw Errors.notFound('DEVELOPER_NOT_FOUND', 'Developer account not found');
  }
  return toSafeDeveloper(developer);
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

  if (role === 'REGIONAL_MANAGER') {
    const existing = await db.orm.public.RegionalManager.where({ id: userId }).first();
    if (!existing) {
      throw Errors.notFound('REGIONAL_MANAGER_NOT_FOUND', 'Regional manager account not found');
    }

    await db.orm.public.RegionalManager.where({ id: userId }).update({
      preferredLang: input.preferredLang,
      updatedAt: now,
    });

    await logAudit({
      entityType: 'RegionalManager',
      entityId: userId,
      action: 'REGIONAL_MANAGER_LANGUAGE_UPDATED',
      oldValue: { preferredLang: existing.preferredLang },
      newValue: { preferredLang: input.preferredLang },
      actorId: userId,
      actorRole: 'REGIONAL_MANAGER',
      channel: input.channel,
    });

    return {
      role: 'REGIONAL_MANAGER' as const,
      user: await toSafeRegionalManager({
        ...existing,
        preferredLang: input.preferredLang,
      }),
    };
  }

  throw Errors.forbidden(
    'ROLE_FORBIDDEN',
    `Language update via this endpoint is not configured for role ${role}`,
  );
}

/**
 * Wrong current PINs count towards the same lockout as sign-in, so an unlocked phone
 * cannot be used to guess the PIN. They answer 400, not 401: the session is still valid.
 */
export async function changeDriverPin(driverId: string, input: ChangePinInput): Promise<void> {
  const driver = await db.orm.public.Driver.where({ id: driverId }).first();
  if (!driver) {
    throw Errors.notFound('DRIVER_NOT_FOUND', 'Driver account not found');
  }

  const now = new Date();
  const lockedError = (lockedUntil: Date) =>
    Errors.forbidden(
      'ACCOUNT_LOCKED',
      'Account temporarily locked due to too many failed attempts',
      {
        lockedUntil: lockedUntil.toISOString(),
        remainingSeconds: Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000),
      },
    );
  if (driver.lockedUntil && driver.lockedUntil.getTime() > now.getTime()) {
    throw lockedError(driver.lockedUntil);
  }

  const audit = (action: string, newValue: Record<string, string | number | null>) =>
    logAudit({
      entityType: 'Driver',
      entityId: driver.id,
      action,
      newValue,
      actorId: driver.id,
      actorRole: 'DRIVER',
      channel: input.channel,
    });

  if (!(await bcrypt.compare(input.currentPin, driver.passwordHash))) {
    const failedAttempts = (driver.lockedUntil ? 0 : driver.failedAttempts) + 1;
    const lockedUntil =
      failedAttempts >= env.AUTH_MAX_FAILED_ATTEMPTS
        ? new Date(now.getTime() + env.AUTH_LOCKOUT_MINUTES * 60_000)
        : null;
    await db.orm.public.Driver.where({ id: driver.id }).update({
      failedAttempts,
      lockedUntil,
      updatedAt: now,
    });
    await audit(lockedUntil ? 'DRIVER_PIN_CHANGE_LOCKED' : 'DRIVER_PIN_CHANGE_FAILED', {
      failedAttempts,
      lockedUntil: lockedUntil?.toISOString() ?? null,
    });
    if (lockedUntil) throw lockedError(lockedUntil);
    throw Errors.badRequest('WRONG_CURRENT_PIN', 'The current PIN is not correct');
  }

  if (input.newPin === input.currentPin) {
    throw Errors.badRequest('PIN_UNCHANGED', 'The new PIN must be different from the current PIN');
  }

  await db.orm.public.Driver.where({ id: driver.id }).update({
    passwordHash: await bcrypt.hash(input.newPin, 10),
    failedAttempts: 0,
    lockedUntil: null,
    updatedAt: now,
  });
  await audit('DRIVER_PIN_CHANGED', { channel: input.channel });
}

/** One sign-in for both station roles, by email or phone. */
export async function loginStationOperator(input: StationLoginInput) {
  const identifier = input.identifier.trim();
  const key = identifier.includes('@')
    ? { email: identifier.toLowerCase() }
    : { phone: normalizeEthiopianPhone(identifier) };
  const shared = {
    password: input.password,
    channel: 'Web',
    invalidMessage: 'Invalid phone/email or password',
  };

  const manager = await db.orm.public.StationManager.where(key).first();
  if (manager) {
    await verifyAccountWithLockout({
      ...shared,
      account: manager,
      role: 'STATION_MANAGER',
      entityType: 'StationManager',
      loginAuditExtra: { stationId: manager.stationId },
      updateAttemptState: async (id, patch) => {
        await db.orm.public.StationManager.where({ id }).update(patch);
      },
    });
    return stationSession(manager, 'STATION_MANAGER', manager.stationId);
  }

  const operator = await db.orm.public.StationOperator.where({ ...key, isDeleted: false }).first();
  if (operator && !operator.isActive) {
    throw Errors.forbidden('ACCOUNT_SUSPENDED', 'This operator account is currently suspended');
  }
  const verified = await verifyAccountWithLockout({
    ...shared,
    account: operator,
    role: 'STATION_OPERATOR',
    entityType: 'StationOperator',
    loginAuditExtra: operator ? { stationId: operator.assignedStationId } : undefined,
    updateAttemptState: async (id, patch) => {
      await db.orm.public.StationOperator.where({ id }).update(patch);
    },
  });
  return stationSession(verified, 'STATION_OPERATOR', verified.assignedStationId);
}

async function stationSession(
  account: { id: string; name: string; email: string; phone: string; preferredLang: LanguageCode },
  role: 'STATION_MANAGER' | 'STATION_OPERATOR',
  stationId: string,
) {
  const { id, name, email, phone, preferredLang } = account;
  const station = await db.orm.public.Station.where({ id: stationId }).first();
  return {
    token: signAccessToken({ sub: id, role, name, email, phone, stationId, preferredLang }),
    user: { id, name, email, phone, role, stationId, stationName: station?.name ?? '' },
  };
}
