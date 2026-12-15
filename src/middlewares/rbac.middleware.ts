import type { NextFunction, Request, Response } from 'express';
import type { UserRole } from '../utils/jwt.js';
import { sendError } from '../utils/response.js';

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      sendError(res, 401, 'UNAUTHORIZED', 'Authentication required');
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      sendError(
        res,
        403,
        'FORBIDDEN',
        `Role ${req.user.role} is not authorized to perform this action`
      );
      return;
    }

    next();
  };
}
