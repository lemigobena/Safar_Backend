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

export type UpdateDeveloperConfigInput = z.infer<typeof updateDeveloperConfigSchema>;
export type ProvisionAccountInput = z.infer<typeof provisionAccountSchema>;
export type ToggleAccountStatusInput = z.infer<typeof toggleAccountStatusSchema>;
