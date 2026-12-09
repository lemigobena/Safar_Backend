import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default('dev-only-jwt-secret-change-in-production'),
  JWT_EXPIRES_IN: z.string().min(1).default('7d'),
  QR_SIGNING_SECRET: z
    .string()
    .min(16, 'QR_SIGNING_SECRET must be at least 16 characters')
    .default('dev-only-qr-signing-secret-change-in-prod'),
  TELEBIRR_WEBHOOK_SECRET: z
    .string()
    .min(8)
    .default('dev-telebirr-webhook-secret'),
  CBE_BIRR_WEBHOOK_SECRET: z
    .string()
    .min(8)
    .default('dev-cbe-birr-webhook-secret'),
  SEAT_LOCK_TTL_MINUTES: z.coerce.number().int().positive().default(10),
  SEAT_LOCK_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().positive().default(30),
  USSD_SERVICE_CODE: z.string().min(1).default('*842#'),
  CORS_ORIGIN: z.string().default('*'),
  AUTH_MAX_FAILED_ATTEMPTS: z.coerce.number().int().positive().default(5),
  AUTH_LOCKOUT_MINUTES: z.coerce.number().int().positive().default(15),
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
