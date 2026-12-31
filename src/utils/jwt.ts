import crypto from 'node:crypto';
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
  phone?: string | undefined;
  email?: string | undefined;
  stationId?: string | undefined;
  regionId?: string | undefined;
  preferredLang?: LanguageCode | undefined;
  name: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as NonNullable<SignOptions['expiresIn']>,
    issuer: 'safar-backend',
  };
  return jwt.sign(payload, env.JWT_SECRET, options);
}

/** Alias used by Station Operator / Station Manager modules. */
export const signAuthToken = signAccessToken;

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET, {
    issuer: 'safar-backend',
  });

  if (typeof decoded !== 'object' || decoded === null) {
    throw new Error('Invalid token payload');
  }

  const record = decoded as Record<string, unknown>;
  if (typeof record['sub'] !== 'string' || typeof record['role'] !== 'string') {
    throw new Error('Malformed token claims');
  }

  return {
    sub: record['sub'],
    role: record['role'] as UserRole,
    phone: typeof record['phone'] === 'string' ? record['phone'] : '',
    ...(typeof record['email'] === 'string' ? { email: record['email'] } : {}),
    ...(typeof record['stationId'] === 'string' ? { stationId: record['stationId'] } : {}),
    ...(typeof record['regionId'] === 'string' ? { regionId: record['regionId'] } : {}),
    preferredLang: (record['preferredLang'] as LanguageCode | undefined) ?? 'EN',
    name: typeof record['name'] === 'string' ? record['name'] : '',
  };
}

export interface SignedQrTicketPayload {
  v: 1;
  bookingCode: string;
  reservationId: string;
  tripId: string;
  seatNo: number;
  passengerId: string | null;
  status: string;
  issuedAt: string;
}

export interface SignedQrResult {
  payload: SignedQrTicketPayload;
  token: string;
  signature: string;
}

function hmacSha256Base64Url(input: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(input, 'utf8')
    .digest('base64url');
}

export function signQrTicket(payload: SignedQrTicketPayload): SignedQrResult {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = hmacSha256Base64Url(encodedPayload, env.QR_SIGNING_SECRET);
  return {
    payload,
    token: `${encodedPayload}.${signature}`,
    signature,
  };
}

export function verifyQrTicket(token: string): {
  valid: boolean;
  payload: SignedQrTicketPayload | null;
} {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, payload: null };
  }

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) {
    return { valid: false, payload: null };
  }

  const expectedSig = hmacSha256Base64Url(encodedPayload, env.QR_SIGNING_SECRET);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, payload: null };
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as SignedQrTicketPayload;
    if (parsed.v !== 1 || typeof parsed.bookingCode !== 'string') {
      return { valid: false, payload: null };
    }
    return { valid: true, payload: parsed };
  } catch {
    return { valid: false, payload: null };
  }
}

export function verifyHmacHexOrBase64(
  rawBody: string | Buffer,
  secret: string,
  providedSignature: string,
): boolean {
  if (!providedSignature) return false;

  const cleanSig = providedSignature.trim().replace(/^sha256=/i, '');
  const bodyBuf = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;

  const expectedHex = crypto.createHmac('sha256', secret).update(bodyBuf).digest('hex');
  const expectedB64 = crypto.createHmac('sha256', secret).update(bodyBuf).digest('base64');
  const expectedB64Url = crypto
    .createHmac('sha256', secret)
    .update(bodyBuf)
    .digest('base64url');

  const candidate = Buffer.from(cleanSig, 'utf8');
  for (const expected of [expectedHex, expectedB64, expectedB64Url]) {
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (
      candidate.length === expectedBuf.length &&
      crypto.timingSafeEqual(candidate, expectedBuf)
    ) {
      return true;
    }
  }
  return false;
}
