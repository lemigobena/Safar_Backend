import { z } from 'zod';

export const tripIdParamsSchema = z
  .object({
    id: z.string().uuid('Trip ID must be a valid UUID'),
  })
  .strict();

export type TripIdParams = z.infer<typeof tripIdParamsSchema>;
