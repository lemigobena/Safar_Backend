import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError, Errors } from '../utils/response.js';

function secretsMatch(expected: string, provided: string): boolean {
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

export const requireUssdGatewaySecret: RequestHandler = (req, _res, next) => {
  const configuredSecret = env.USSD_GATEWAY_SECRET;
  if (!configuredSecret) {
    next(new AppError(503, 'USSD_GATEWAY_DISABLED', 'USSD gateway endpoint is not configured'));
    return;
  }

  const rawHeader = req.headers['x-ussd-gateway-secret'];
  const providedSecret = typeof rawHeader === 'string' ? rawHeader : undefined;

  if (!providedSecret || !secretsMatch(configuredSecret, providedSecret)) {
    next(
      Errors.unauthorized(
        'USSD_GATEWAY_UNAUTHORIZED',
        'Missing or invalid USSD gateway secret',
      ),
    );
    return;
  }

  next();
};
