import { randomBytes } from 'node:crypto';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
}

if (!process.env.QR_SIGNING_SECRET) {
  process.env.QR_SIGNING_SECRET = randomBytes(32).toString('hex');
}

if (!process.env.USSD_GATEWAY_SECRET) {
  process.env.USSD_GATEWAY_SECRET = randomBytes(32).toString('hex');
}
