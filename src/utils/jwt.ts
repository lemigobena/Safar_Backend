import jwt from 'jsonwebtoken';
import type { SignOptions } from 'jsonwebtoken';
import { env } from '../config/env.js';

export type UserRole =
  | 'PASSENGER'
  | 'DRIVER'
  | 'STATION_OPERATOR'
  | 'STATION_MANAGER'
  | 'REGIONAL_MANAGER'
  | 'FEDERAL_MANAGER'
  | 'DEVELOPER';

export type LanguageCode = 'EN' | 'AM' | 'AO';

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  phone: string;
  preferredLang: LanguageCode;
  name: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as NonNullable<SignOptions['expiresIn']>,
    issuer: 'safar-backend',
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET, {
    issuer: 'safar-backend',
  });

  if (typeof decoded !== 'object' || decoded === null) {
    throw new Error('Invalid token payload');
  }

  const record = decoded as Record<string, unknown>;
  if (
    typeof record['sub'] !== 'string' ||
    typeof record['role'] !== 'string' ||
    typeof record['phone'] !== 'string'
  ) {
    throw new Error('Malformed token claims');
  }

  return {
    sub: record['sub'],
    role: record['role'] as UserRole,
    phone: record['phone'],
    preferredLang: (record['preferredLang'] as LanguageCode | undefined) ?? 'EN',
    name: typeof record['name'] === 'string' ? record['name'] : '',
  };
}
