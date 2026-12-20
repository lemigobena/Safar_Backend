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

export type InitiatePaymentInput = z.infer<typeof initiatePaymentSchema>;
export type TxRefParams = z.infer<typeof txRefParamsSchema>;
