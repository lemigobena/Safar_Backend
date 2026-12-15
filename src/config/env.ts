import 'dotenv/config';

export const env = {
  PORT: Number(process.env['PORT'] ?? 3000),
  NODE_ENV: process.env['NODE_ENV'] ?? 'development',
  JWT_SECRET: process.env['JWT_SECRET'] ?? 'safar-dev-secret-change-in-production',
  JWT_EXPIRES_IN: process.env['JWT_EXPIRES_IN'] ?? '12h',
  DATABASE_URL: process.env['DATABASE_URL'] ?? 'postgresql://safar:safar@localhost:5432/safar',
  SEAT_LOCK_TTL_MS: 10 * 60 * 1000,
  SEAT_LOCK_SWEEP_INTERVAL_MS: 15 * 1000,
} as const;
