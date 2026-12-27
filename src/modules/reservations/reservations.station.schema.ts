import { z } from 'zod';

export const holdSeatsSchema = z.object({
  tripId: z.string().min(1, 'tripId is required'),
  seats: z
    .array(z.string().regex(/^\d{2}[A-D]$/, 'Seat label must follow 2+2 format like 03A'))
    .min(1, 'Select at least one seat'),
  walkInName: z.string().trim().min(2, 'Passenger name is required'),
  walkInPhone: z.string().trim().min(7, 'Valid phone number is required'),
});

export const checkoutReservationsSchema = z.object({
  reservationIds: z.array(z.string().min(1)).min(1, 'At least one reservationId is required'),
  method: z.enum(['OperatorCash', 'MobileMoney']).default('OperatorCash'),
});

export type HoldSeatsInput = z.infer<typeof holdSeatsSchema>;
export type CheckoutReservationsInput = z.infer<typeof checkoutReservationsSchema>;
