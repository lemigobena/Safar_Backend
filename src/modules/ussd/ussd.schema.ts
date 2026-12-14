import { z } from 'zod';
import { env } from '../../config/env.js';
import { ethiopianPhoneSchema } from '../auth/auth.schema.js';

export const ussdSessionSchema = z
  .object({
    sessionId: z.string().trim().min(1, 'sessionId is required').max(128),
    phoneNumber: ethiopianPhoneSchema,
    text: z.string().max(200).optional().default(''),
    serviceCode: z
      .string()
      .trim()
      .optional()
      .default(env.USSD_SERVICE_CODE)
      .refine(
        (code) => code === '*842#' || code === '*842*4#' || code === env.USSD_SERVICE_CODE,
        {
          message: 'Unsupported USSD service code. Expected *842# or *842*4#',
        },
      ),
  })
  .strict();

export type UssdSessionInput = z.infer<typeof ussdSessionSchema>;
