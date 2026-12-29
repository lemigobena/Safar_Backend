import { z } from 'zod';
import { ethiopianPhoneSchema } from '../auth/auth.schema.js';

export const provisionAccountSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name is required').max(120),
    email: z.string().trim().email('Valid email address is required').toLowerCase(),
    phone: ethiopianPhoneSchema,
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    preferredLang: z.enum(['EN', 'AM', 'AO']).optional().default('EN'),
  })
  .strict();

export const accountParamsSchema = z
  .object({
    id: z.string().uuid('Account id must be a valid UUID'),
  })
  .strict();

// System Admins may suspend/activate/unlock Passenger and Driver accounts.
// Only the primary (first) System Admin may also manage other System Admin (Developer) accounts.
export const toggleAccountStatusSchema = z
  .object({
    role: z.enum(['Passenger', 'Driver', 'Developer']),
    isActive: z.boolean(),
  })
  .strict();

export const unlockAccountSchema = z
  .object({
    role: z.enum(['Passenger', 'Driver', 'Developer']),
  })
  .strict();

export const changeDeveloperPasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(128),
    newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
  })
  .strict();

export const deleteDeveloperAccountSchema = z
  .object({
    password: z.string().min(1, 'Password confirmation is required').max(128),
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

export type ProvisionAccountInput = z.infer<typeof provisionAccountSchema>;
export type ToggleAccountStatusInput = z.infer<typeof toggleAccountStatusSchema>;
export type UnlockAccountInput = z.infer<typeof unlockAccountSchema>;
export type ChangeDeveloperPasswordInput = z.infer<typeof changeDeveloperPasswordSchema>;
export type DeleteDeveloperAccountInput = z.infer<typeof deleteDeveloperAccountSchema>;
export type SimulateUssdInput = z.infer<typeof simulateUssdSchema>;
export type VerifyWebhookInput = z.infer<typeof verifyWebhookSchema>;
