import 'dotenv/config';
import { z } from 'zod';

const DISALLOWED_DEFAULT_SECRETS = new Set([
  'dev-only-jwt-secret-change-in-production',
  'dev-only-qr-signing-secret-change-in-prod',
]);

function secretSchema(name: string) {
  return z
    .string(`${name} is required`)
    .min(32, `${name} must be at least 32 characters`)
    .refine(
      (value) => !DISALLOWED_DEFAULT_SECRETS.has(value),
      `${name} must not use a known default value`,
    );
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: secretSchema('JWT_SECRET'),
  JWT_EXPIRES_IN: z.string().min(1).default('7d'),
  QR_SIGNING_SECRET: secretSchema('QR_SIGNING_SECRET'),
  TELEBIRR_WEBHOOK_SECRET: z.string().min(8).default('dev-telebirr-webhook-secret'),
  CBE_BIRR_WEBHOOK_SECRET: z.string().min(8).default('dev-cbe-birr-webhook-secret'),
  USSD_GATEWAY_SECRET: z
    .string()
    .optional()
    .transform((value) => {
      if (value === undefined || value.trim() === '') return undefined;
      return value;
    })
    .refine(
      (value) => value === undefined || value.length >= 32,
      'USSD_GATEWAY_SECRET must be at least 32 characters',
    ),
  SEAT_LOCK_TTL_MINUTES: z.coerce.number().int().positive().default(10),
  SEAT_LOCK_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().positive().default(30),
  USSD_SERVICE_CODE: z.string().min(1).default('*842#'),
  CORS_ORIGIN: z.string().default('*'),
  AUTH_MAX_FAILED_ATTEMPTS: z.coerce.number().int().positive().default(5),
  AUTH_LOCKOUT_MINUTES: z.coerce.number().int().positive().default(15),
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  LOGIN_RATE_LIMIT_PER_IP_PHONE: z.coerce.number().int().positive().default(10),
  LOGIN_RATE_LIMIT_PER_IP: z.coerce.number().int().positive().default(100),
  TRIP_AVERAGE_SPEED_KMH: z.coerce.number().positive().default(50),
  TRIP_DEFAULT_DURATION_MINUTES: z.coerce.number().int().positive().default(240),
  DRIVER_TAX_PERCENT: z.coerce.number().min(0).max(100).default(15),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = parsed.data;
export type Env = typeof env;
