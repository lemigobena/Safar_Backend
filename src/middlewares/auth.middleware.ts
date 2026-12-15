import type { NextFunction, Request, Response } from 'express';
import { verifyAuthToken, type AuthTokenPayload } from '../utils/jwt.js';
import { sendError } from '../utils/response.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    sendError(res, 401, 'UNAUTHORIZED', 'Missing or invalid Bearer token');
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  try {
    req.user = verifyAuthToken(token);
    next();
  } catch {
    sendError(res, 401, 'INVALID_TOKEN', 'Authentication token is invalid or expired');
  }
}
