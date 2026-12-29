import { z } from 'zod';
import { ethiopianPhoneSchema } from '../auth/auth.schema.js';

export const languageSchema = z.enum(['EN', 'AM', 'AO']);

export const registerPassengerSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(120, 'Name must be at most 120 characters'),
    phone: ethiopianPhoneSchema,
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128, 'Password must be at most 128 characters'),
    preferredLang: languageSchema.optional().default('EN'),
    channel: z.enum(['Mobile', 'Web']).optional().default('Mobile'),
  })
  .strict();

export const passengerTripsQuerySchema = z
  .object({
    origin: z.string().trim().min(1).max(120).optional(),
    destination: z.string().trim().min(1).max(120).optional(),
    date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD')
      .optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const updatePassengerProfileSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(120, 'Name must be at most 120 characters')
      .optional(),
    preferredLang: languageSchema.optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.preferredLang !== undefined, {
    message: 'Provide at least one field to update (name or preferredLang)',
  });

export const passengerTicketsQuerySchema = z
  .object({
    status: z.enum(['confirmed', 'all']).optional().default('confirmed'),
  })
  .strict();

export const verifyTicketQrSchema = z
  .object({
    token: z.string().trim().min(10, 'QR token is required'),
  })
  .strict();

export const TWO_HOUR_WINDOW_KEYS = [
  '00-02',
  '02-04',
  '04-06',
  '06-08',
  '08-10',
  '10-12',
  '12-14',
  '14-16',
  '16-18',
  '18-20',
  '20-22',
  '22-24',
] as const;

export const tripTimeWindowSchema = z.enum(TWO_HOUR_WINDOW_KEYS);

export const createTripRequestSchema = z
  .object({
    routeId: z.string().uuid('routeId must be a valid UUID'),
    requestedDate: z
      .string()
      .trim()
      .refine(
        (val) => !Number.isNaN(Date.parse(val)),
        'requestedDate must be a valid ISO date (YYYY-MM-DD or ISO-8601 timestamp)',
      ),
    timeWindow: tripTimeWindowSchema.optional(),
    seatsRequested: z.coerce
      .number()
      .int('seatsRequested must be an integer')
      .min(1, 'Request at least 1 seat')
      .max(10, 'Maximum 10 seats per trip request')
      .optional()
      .default(1),
    channel: z.enum(['Mobile', 'Web', 'USSD']).optional().default('Mobile'),
  })
  .strict();

export const passengerDemandQuerySchema = z
  .object({
    routeId: z.string().uuid('routeId must be a valid UUID').optional(),
    date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD')
      .optional(),
    timeWindow: tripTimeWindowSchema.optional(),
    origin: z.string().trim().min(1).max(120).optional(),
    destination: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type RegisterPassengerInput = z.infer<typeof registerPassengerSchema>;
export type PassengerTripsQuery = z.infer<typeof passengerTripsQuerySchema>;
export type UpdatePassengerProfileInput = z.infer<typeof updatePassengerProfileSchema>;
export type PassengerTicketsQuery = z.infer<typeof passengerTicketsQuerySchema>;
export type VerifyTicketQrInput = z.infer<typeof verifyTicketQrSchema>;
export type CreateTripRequestInput = z.infer<typeof createTripRequestSchema>;
export type PassengerDemandQuery = z.infer<typeof passengerDemandQuerySchema>;
