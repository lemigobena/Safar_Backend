import type { RequestHandler } from 'express';
import { db } from '../config/db.js';
import { verifyAccessToken } from '../utils/jwt.js';
import type { AccessTokenPayload, LanguageCode, UserRole } from '../utils/jwt.js';
import { Errors } from '../utils/response.js';

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
  phone: string;
  email?: string | undefined;
  stationId?: string | undefined;
  regionId?: string | undefined;
  preferredLang: LanguageCode;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
    }
  }
}

function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const parts = headerValue.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }
  return parts[1];
}

type AccountResolution =
  | { status: 'ok'; user: AuthenticatedUser }
  | { status: 'missing' }
  | { status: 'disabled' };

async function resolveAuthenticatedUser(claims: AccessTokenPayload): Promise<AccountResolution> {
  if (claims.role === 'DRIVER') {
    const driver = await db.orm.public.Driver.where({ id: claims.sub }).first();
    if (!driver) return { status: 'missing' };
    if (!driver.isActive) return { status: 'disabled' };
    return {
      status: 'ok',
      user: {
        id: driver.id,
        role: 'DRIVER',
        phone: driver.phone,
        preferredLang: driver.preferredLang,
        name: driver.name,
      },
    };
  }

  if (claims.role === 'PASSENGER') {
    const passenger = await db.orm.public.Passenger.where({ id: claims.sub }).first();
    if (!passenger) return { status: 'missing' };
    if (!passenger.isActive) return { status: 'disabled' };
    return {
      status: 'ok',
      user: {
        id: passenger.id,
        role: 'PASSENGER',
        phone: passenger.phone,
        preferredLang: passenger.preferredLang,
        name: passenger.name,
      },
    };
  }

  if (claims.role === 'STATION_MANAGER' || claims.role === 'STATION_OPERATOR') {
    const manager =
      claims.role === 'STATION_MANAGER'
        ? await db.orm.public.StationManager.where({ id: claims.sub }).first()
        : null;
    const operator =
      claims.role === 'STATION_OPERATOR'
        ? await db.orm.public.StationOperator.where({ id: claims.sub, isDeleted: false }).first()
        : null;
    const account = manager ?? operator;
    if (!account) return { status: 'missing' };
    if (!account.isActive) return { status: 'disabled' };
    return {
      status: 'ok',
      user: {
        id: account.id,
        role: claims.role,
        phone: account.phone,
        email: account.email,
        // From the database, so moving someone to another station takes effect at once.
        stationId: manager ? manager.stationId : operator!.assignedStationId,
        preferredLang: account.preferredLang,
        name: account.name,
      },
    };
  }

  if (claims.role === 'FEDERAL_MANAGER') {
    const fm = await db.orm.public.FederalManager.where({ id: claims.sub }).first();
    if (!fm) return { status: 'missing' };
    if (!fm.isActive) return { status: 'disabled' };
    return {
      status: 'ok',
      user: {
        id: fm.id,
        role: 'FEDERAL_MANAGER',
        phone: fm.phone,
        email: fm.email,
        preferredLang: fm.preferredLang,
        name: fm.name,
      },
    };
  }

  if (claims.role === 'REGIONAL_MANAGER') {
    const rm = await db.orm.public.RegionalManager.where({ id: claims.sub }).first();
    if (!rm) return { status: 'missing' };
    if (!rm.isActive) return { status: 'disabled' };
    return {
      status: 'ok',
      user: {
        id: rm.id,
        role: 'REGIONAL_MANAGER',
        phone: rm.phone,
        email: rm.email,
        regionId: rm.regionId,
        preferredLang: rm.preferredLang,
        name: rm.name,
      },
    };
  }

  return {
    status: 'ok',
    user: {
      id: claims.sub,
      role: claims.role,
      phone: claims.phone ?? '',
      ...(claims.email !== undefined ? { email: claims.email } : {}),
      ...(claims.stationId !== undefined ? { stationId: claims.stationId } : {}),
      ...(claims.regionId !== undefined ? { regionId: claims.regionId } : {}),
      preferredLang: claims.preferredLang ?? 'EN',
      name: claims.name,
    },
  };
}

export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    next(Errors.unauthorized('AUTH_TOKEN_MISSING', 'Missing or malformed Bearer token'));
    return;
  }

  let claims: AccessTokenPayload;
  try {
    claims = verifyAccessToken(token);
  } catch {
    next(Errors.unauthorized('AUTH_TOKEN_INVALID', 'Invalid or expired authentication token'));
    return;
  }

  try {
    const resolved = await resolveAuthenticatedUser(claims);
    if (resolved.status === 'missing') {
      next(Errors.unauthorized('AUTH_TOKEN_INVALID', 'Invalid or expired authentication token'));
      return;
    }
    if (resolved.status === 'disabled') {
      next(Errors.unauthorized('ACCOUNT_DISABLED', 'This account has been deactivated'));
      return;
    }
    req.user = resolved.user;
    next();
  } catch (err) {
    next(err);
  }
};

/** Alias used by Station Operator / Station Manager / Approvals / Reports modules. */
export const requireAuth: RequestHandler = authenticate;

export const optionalAuth: RequestHandler = async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    next();
    return;
  }

  let claims: AccessTokenPayload;
  try {
    claims = verifyAccessToken(token);
  } catch {
    // Optional auth ignores invalid tokens so public endpoints remain accessible.
    next();
    return;
  }

  try {
    const resolved = await resolveAuthenticatedUser(claims);
    if (resolved.status === 'ok') {
      req.user = resolved.user;
    }
    next();
  } catch (err) {
    next(err);
  }
};
