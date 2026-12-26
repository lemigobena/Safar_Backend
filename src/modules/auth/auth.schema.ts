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

export const languageCodeSchema = z.enum(['EN', 'AM', 'AO']);

export const phoneLoginSchema = z
  .object({
    phone: ethiopianPhoneSchema,
    password: z.string().min(1, 'Password is required'),
    channel: z.enum(['Mobile', 'Web']).optional().default('Mobile'),
    role: z.enum(['DRIVER', 'PASSENGER']).optional(),
  })
  .strict();

export const stationLoginSchema = z
  .object({
    identifier: z.string().trim().min(3, 'Phone or email is required'),
    password: z.string().min(1, 'Password is required'),
  })
  .strict();

export const loginSchema = z.union([phoneLoginSchema, stationLoginSchema]);

export const developerLoginSchema = z
  .object({
    email: z.string().trim().email('Enter a valid developer email address').toLowerCase(),
    password: z.string().min(1, 'Password is required'),
    channel: z.enum(['Web']).optional().default('Web'),
  })
  .strict();

export const federalLoginSchema = z
  .object({
    email: z.string().trim().email('Enter a valid email address').toLowerCase(),
    password: z.string().min(1, 'Password is required'),
    channel: z.enum(['Web']).optional().default('Web'),
  })
  .strict();

export const regionalLoginSchema = z
  .object({
    identifier: z.string().trim().min(3, 'Email or phone number is required'),
    password: z.string().min(1, 'Password is required'),
    channel: z.enum(['Web']).optional().default('Web'),
  })
  .strict();

export const updateLanguageSchema = z
  .object({
    preferredLang: languageCodeSchema,
    channel: z.enum(['Mobile', 'Web']).optional().default('Mobile'),
  })
  .strict();

export const changePinSchema = z
  .object({
    currentPin: z.string().min(1, 'Current PIN is required').max(72),
    newPin: z.string().regex(/^\d{6}$/, 'The new PIN must be 6 digits'),
    channel: z.enum(['Mobile', 'Web']).optional().default('Mobile'),
  })
  .strict();

export type ChangePinInput = z.infer<typeof changePinSchema>;
export type DeveloperLoginInput = z.infer<typeof developerLoginSchema>;
export type FederalLoginInput = z.infer<typeof federalLoginSchema>;
export type RegionalLoginInput = z.infer<typeof regionalLoginSchema>;
export type PhoneLoginInput = z.infer<typeof phoneLoginSchema>;
export type StationLoginInput = z.infer<typeof stationLoginSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type UpdateLanguageInput = z.infer<typeof updateLanguageSchema>;
