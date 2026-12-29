import { z } from 'zod';
import { ethiopianPhoneSchema } from '../auth/auth.schema.js';

export const mobileMoneyProviderSchema = z.enum(['TELEBIRR', 'CBE_BIRR']);

export const initiatePaymentSchema = z
  .object({
    reservationId: z.string().uuid('reservationId must be a valid UUID'),
    provider: mobileMoneyProviderSchema.optional().default('TELEBIRR'),
    // Accept string so PAY_AT_STATION / OperatorCash return an explicit 403 block + audit trail.
    method: z.string().trim().min(1, 'method is required').optional().default('MobileMoney'),
    payerPhone: ethiopianPhoneSchema.optional(),
  })
  .strict();

export const txRefParamsSchema = z
  .object({
    txRef: z
      .string()
      .trim()
      .min(4, 'txRef is required')
      .max(64, 'txRef is too long'),
  })
  .strict();

export const simulatePaymentConfirmSchema = z
  .object({
    provider: mobileMoneyProviderSchema.optional().default('TELEBIRR'),
    decision: z.enum(['APPROVE', 'DECLINE']).optional().default('APPROVE'),
    pin: z
      .string()
      .trim()
      .regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits')
      .optional(),
  })
  .strict();

export type InitiatePaymentInput = z.infer<typeof initiatePaymentSchema>;
export type TxRefParams = z.infer<typeof txRefParamsSchema>;
export type SimulatePaymentConfirmInput = z.infer<typeof simulatePaymentConfirmSchema>;
