import { z } from 'zod';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const stationReportQuerySchema = z
  .object({
    from: z.string().regex(ISO_DATE_RE, 'Use YYYY-MM-DD format').optional(),
    to: z.string().regex(ISO_DATE_RE, 'Use YYYY-MM-DD format').optional(),
    format: z.enum(['json', 'csv']).optional(),
    stationId: z.string().trim().optional(),
  })
  .refine((data) => !(data.from && data.to && data.from > data.to), {
    message: 'Start date cannot be later than end date',
    path: ['from'],
  });

export type StationReportQuery = z.infer<typeof stationReportQuerySchema>;

