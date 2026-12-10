import type { RequestHandler } from 'express';
import { verifyAccessToken } from '../utils/jwt.js';
import type { LanguageCode, UserRole } from '../utils/jwt.js';
import { Errors } from '../utils/response.js';

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
  phone: string;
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

export const authenticate: RequestHandler = (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    next(Errors.unauthorized('AUTH_TOKEN_MISSING', 'Missing or malformed Bearer token'));
    return;
  }

  try {
    const claims = verifyAccessToken(token);
    req.user = {
      id: claims.sub,
      role: claims.role,
      phone: claims.phone,
      preferredLang: claims.preferredLang,
      name: claims.name,
    };
    next();
  } catch {
    next(Errors.unauthorized('AUTH_TOKEN_INVALID', 'Invalid or expired authentication token'));
  }
};

export const optionalAuth: RequestHandler = (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    next();
    return;
  }

  try {
    const claims = verifyAccessToken(token);
    req.user = {
      id: claims.sub,
      role: claims.role,
      phone: claims.phone,
      preferredLang: claims.preferredLang,
      name: claims.name,
    };
  } catch {
    // Optional auth ignores invalid tokens so public endpoints remain accessible.
  }
  next();
};
