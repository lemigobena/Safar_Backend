import { z } from 'zod';

export const demandQuerySchema = z.object({
  routeId: z.string().uuid('routeId must be a valid UUID').optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be in YYYY-MM-DD format')
    .optional(),
  window: z
    .string()
    .regex(/^\d{2}-\d{2}$/, 'window must be in HH-HH format (e.g. 08-10)')
    .optional(),
});

export type DemandQueryInput = z.infer<typeof demandQuerySchema>;
