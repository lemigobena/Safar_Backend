import { z } from 'zod';
import { ethiopianPhoneSchema } from '../auth/auth.schema.js';

export const updateDeveloperConfigSchema = z
  .object({
    seatLockTtlMinutes: z.coerce.number().int().min(1).max(60).optional(),
    seatLockSweepIntervalSeconds: z.coerce.number().int().min(5).max(300).optional(),
    authMaxFailedAttempts: z.coerce.number().int().min(3).max(15).optional(),
    authLockoutMinutes: z.coerce.number().int().min(1).max(120).optional(),
    maintenanceMode: z.boolean().optional(),
    ussdShortcode: z
      .string()
      .trim()
      .regex(/^\*\d+#$/, 'USSD shortcode must match *digits# (e.g. *842#)')
      .optional(),
    maxHoldsPerPassenger: z.coerce.number().int().min(1).max(20).optional(),
    webhookGraceSeconds: z.coerce.number().int().min(15).max(900).optional(),
    jwtAccessTtlMinutes: z.coerce.number().int().min(5).max(10080).optional(),
    apiRateLimitPerMin: z.coerce.number().int().min(30).max(2000).optional(),
    authRateLimitPer15m: z.coerce.number().int().min(5).max(200).optional(),
    corsOrigins: z.string().trim().max(1000).optional(),
    defaultLanguage: z.enum(['EN', 'AM', 'AO']).optional(),
    gatewayMode: z.enum(['simulated', 'live']).optional(),
    smsRetryAttempts: z.coerce.number().int().min(0).max(10).optional(),
    allowWalkInBookings: z.boolean().optional(),
    enforceHmacSignatures: z.boolean().optional(),
    verboseRequestLogging: z.boolean().optional(),
    auditRetentionDays: z.coerce.number().int().min(30).max(3650).optional(),
    logRetentionDays: z.coerce.number().int().min(7).max(365).optional(),
    metricsIntervalSeconds: z.coerce.number().int().min(5).max(300).optional(),
    slowQueryThresholdMs: z.coerce.number().int().min(50).max(10000).optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one configuration field to update',
  });

export const provisionAccountSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name is required').max(120),
    email: z.string().trim().email('Valid email address is required').toLowerCase(),
    phone: ethiopianPhoneSchema,
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    role: z.enum(['FederalManager', 'RegionalManager']),
    regionId: z.string().uuid('regionId must be a valid UUID').optional(),
    preferredLang: z.enum(['EN', 'AM', 'AO']).optional().default('EN'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.role === 'RegionalManager' && !data.regionId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['regionId'],
        message: 'regionId is required when provisioning a RegionalManager',
      });
    }
  });

export const accountParamsSchema = z
  .object({
    id: z.string().uuid('Account id must be a valid UUID'),
  })
  .strict();

export const toggleAccountStatusSchema = z
  .object({
    role: z.enum(['FederalManager', 'RegionalManager']),
    isActive: z.boolean(),
  })
  .strict();

export const gatewayHealthQuerySchema = z
  .object({
    simulateTimeout: z.enum(['true', 'false']).optional(),
  })
  .strict();

export const unlockAccountSchema = z
  .object({
    role: z.enum(['FederalManager', 'RegionalManager']),
  })
  .strict();

export const simulateUssdSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(128).optional().default('dev-sim-session'),
    phoneNumber: ethiopianPhoneSchema,
    text: z.string().max(200).optional().default(''),
    serviceCode: z.string().trim().optional().default('*842#'),
  })
  .strict();

export const verifyWebhookSchema = z
  .object({
    provider: z.enum(['TELEBIRR', 'CBE_BIRR']),
    rawPayload: z.string().min(2, 'JSON payload string is required').max(10_000),
    signature: z.string().trim().optional(),
  })
  .strict();

export const serviceParamsSchema = z
  .object({
    id: z.enum([
      'backend',
      'postgres',
      'developer-web',
      'station-operator',
      'station-manager',
      'regional-manager',
      'federal-manager',
      'passenger-mobile',
      'driver-mobile',
    ]),
  })
  .strict();

export type UpdateDeveloperConfigInput = z.infer<typeof updateDeveloperConfigSchema>;
export type ProvisionAccountInput = z.infer<typeof provisionAccountSchema>;
export type ToggleAccountStatusInput = z.infer<typeof toggleAccountStatusSchema>;
export type UnlockAccountInput = z.infer<typeof unlockAccountSchema>;
export type SimulateUssdInput = z.infer<typeof simulateUssdSchema>;
export type VerifyWebhookInput = z.infer<typeof verifyWebhookSchema>;
