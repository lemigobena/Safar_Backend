import type { RequestHandler } from 'express';
import type { UserRole } from '../utils/jwt.js';
import { Errors } from '../utils/response.js';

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
