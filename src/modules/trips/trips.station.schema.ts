import { z } from 'zod';

export const listTripsQuerySchema = z.object({
  corridor: z.string().optional(),
  plate: z.string().optional(),
  status: z
    .enum(['Announced', 'Boarding', 'Approved', 'Departed', 'Arrived', 'Delayed', 'Rejected', 'Cancelled', 'Flagged'])
    .optional(),
  search: z.string().optional(),
});

export type ListTripsQuery = z.infer<typeof listTripsQuerySchema>;
