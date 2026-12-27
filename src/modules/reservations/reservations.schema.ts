import { z } from 'zod';

export const holdReservationSchema = z
  .object({
    tripId: z.string().uuid('tripId must be a valid UUID'),
    seatNo: z.coerce.number().int('seatNo must be an integer').min(1, 'seatNo must be at least 1'),
    channel: z.enum(['Mobile', 'Web']).optional().default('Mobile'),
  })
  .strict();

export const releaseReservationInputSchema = z
  .object({
    reservationId: z.string().uuid('reservationId must be a valid UUID').optional(),
    bookingCode: z
      .string()
      .trim()
      .min(4, 'bookingCode is too short')
      .max(32, 'bookingCode is too long')
      .transform((v) => v.toUpperCase())
      .optional(),
  })
  .strict()
  .refine(
    (data) => data.reservationId !== undefined || data.bookingCode !== undefined,
    {
      message: 'Provide either reservationId or bookingCode',
    },
  );

export const releaseReservationParamsSchema = z
  .object({
    id: z.string().uuid('Reservation ID must be a valid UUID'),
  })
  .strict();

export type HoldReservationInput = z.infer<typeof holdReservationSchema>;
export type ReleaseReservationInput = z.infer<typeof releaseReservationInputSchema>;
export type ReleaseReservationParams = z.infer<typeof releaseReservationParamsSchema>;
