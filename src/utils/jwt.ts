import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export type UserRole =
  | 'PASSENGER'
  | 'DRIVER'
  | 'STATION_OPERATOR'
  | 'STATION_MANAGER'
  | 'REGIONAL_MANAGER'
  | 'FEDERAL_MANAGER'
  | 'DEVELOPER';

export interface AuthTokenPayload {
  sub: string;
  role: UserRole;
  name: string;
  email: string;
  stationId?: string;
}

export function signAuthToken(payload: AuthTokenPayload): string {
  const options: jwt.SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as NonNullable<jwt.SignOptions['expiresIn']>,
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

export function verifyAuthToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET);
  if (typeof decoded === 'string' || !decoded || typeof decoded['sub'] !== 'string') {
    throw new Error('Invalid token payload');
  }
  return decoded as unknown as AuthTokenPayload;
}
