import { z } from 'zod';
import { normalizeEthiopianPhone } from '../../utils/response.js';

export const ethiopianPhoneSchema = z
  .string()
  .trim()
  .min(9, 'Phone number is required')
  .max(20, 'Phone number is too long')
  .transform(normalizeEthiopianPhone)
  .refine((value) => /^\+251[79]\d{8}$/.test(value), {
    message: 'Enter a valid Ethiopian phone number (e.g. +251911223344 or 0911223344)',
  });

export const loginSchema = z
  .object({
    phone: ethiopianPhoneSchema,
    password: z.string().min(1, 'Password is required'),
    channel: z.enum(['Mobile', 'Web']).optional().default('Mobile'),
  })
  .strict();

export const developerLoginSchema = z
  .object({
    email: z.string().trim().email('Enter a valid developer email address').toLowerCase(),
    password: z.string().min(1, 'Password is required'),
    channel: z.enum(['Web']).optional().default('Web'),
  })
  .strict();

export type LoginInput = z.infer<typeof loginSchema>;
export type DeveloperLoginInput = z.infer<typeof developerLoginSchema>;
