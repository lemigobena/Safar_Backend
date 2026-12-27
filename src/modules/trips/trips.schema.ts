import { z } from 'zod';
import { isValidEthiopianDate } from '../../utils/ethiopianTime.js';

export const tripStatusEnum = z.enum([
  'Announced',
  'Boarding',
  'Approved',
  'Departed',
  'Arrived',
  'Delayed',
  'Rejected',
  'Cancelled',
]);

export const tripIdParamsSchema = z.object({
  id: z.string().uuid('Trip ID must be a valid UUID'),
});

export const driverTripsQuerySchema = z.object({
  status: tripStatusEnum.optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be in YYYY-MM-DD format')
    .refine(isValidEthiopianDate, {
      message: 'date must be a valid calendar date',
    })
    .optional(),
  limit: z.coerce
    .number()
    .int('limit must be an integer')
    .min(1, 'limit must be at least 1')
    .max(200, 'limit must be at most 200')
    .optional(),
  offset: z.coerce
    .number()
    .int('offset must be an integer')
    .min(0, 'offset must be at least 0')
    .optional(),
});

const announceTripBaseShape = {
  routeId: z.string().uuid('routeId must be a valid UUID'),
  vehicleId: z.string().uuid('vehicleId must be a valid UUID'),
  stationId: z.string().uuid('stationId must be a valid UUID').optional(),
  plannedDeparture: z.string().datetime({
    offset: true,
    message: 'plannedDeparture must be a valid ISO-8601 datetime with timezone',
  }),
  offeredSeats: z.coerce.number().int().positive('offeredSeats must be >= 1').optional(),
  channel: z.enum(['Mobile', 'USSD']).optional().default('Mobile'),
};

export const announceTripSchema = z.object(announceTripBaseShape).strict();

export const announceRoundTripSchema = z
  .object({
    ...announceTripBaseShape,
    returnDeparture: z.string().datetime({
      offset: true,
      message: 'returnDeparture must be a valid ISO-8601 datetime with timezone',
    }),
  })
  .strict();

export const reportDelayCancelSchema = z
  .object({
    status: z.enum(['Delayed', 'Cancelled']),
    reason: z.string().trim().min(2, 'Reason is required').max(300),
    delayMinutes: z.coerce.number().int().positive().max(720).optional(),
    channel: z.enum(['Mobile', 'USSD']).optional().default('Mobile'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.status === 'Delayed' && data.delayMinutes === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['delayMinutes'],
        message: 'delayMinutes is required when reporting a delay',
      });
    }
  });

export type TripIdParams = z.infer<typeof tripIdParamsSchema>;
export type DriverTripsQueryInput = z.infer<typeof driverTripsQuerySchema>;
export type AnnounceTripInput = z.infer<typeof announceTripSchema>;
export type AnnounceRoundTripInput = z.infer<typeof announceRoundTripSchema>;
export type ReportDelayCancelInput = z.infer<typeof reportDelayCancelSchema>;
