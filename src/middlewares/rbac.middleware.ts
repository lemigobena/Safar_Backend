import type { RequestHandler } from 'express';
import type { UserRole } from '../utils/jwt.js';
import { Errors } from '../utils/response.js';

export const ALL_SAFAR_ROLES: readonly UserRole[] = [
  'PASSENGER',
  'DRIVER',
  'STATION_OPERATOR',
  'STATION_MANAGER',
  'REGIONAL_MANAGER',
  'FEDERAL_MANAGER',
  'DEVELOPER',
] as const;

export const GOVERNANCE_ROLES: readonly UserRole[] = [
  'DEVELOPER',
  'FEDERAL_MANAGER',
  'REGIONAL_MANAGER',
  'STATION_MANAGER',
  'STATION_OPERATOR',
] as const;

export function requireRoles(...allowedRoles: UserRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      next(Errors.unauthorized('AUTH_REQUIRED', 'Authentication required'));
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(
        Errors.forbidden(
          'ROLE_FORBIDDEN',
          `Role ${req.user.role} is not permitted to access this resource`,
          { requiredRoles: allowedRoles, currentRole: req.user.role },
        ),
      );
      return;
    }

    next();
  };
}

/**
 * Blocks Developer accounts from mutating operational transit/payment entities
 * (Developer console has read-only operational access and only provisions top-tier accounts).
 */
export const blockDeveloperOperationalWrite: RequestHandler = (req, _res, next) => {
  if (req.user?.role === 'DEVELOPER' && req.method !== 'GET' && req.method !== 'HEAD') {
    next(
      Errors.forbidden(
        'DEVELOPER_READ_ONLY',
        'Developer accounts have read-only access to operational data',
      ),
    );
    return;
  }
  next();
};

