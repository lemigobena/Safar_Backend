import { z } from 'zod';
import { isValidEthiopianDate } from '../../utils/ethiopianTime.js';

const calendarDate = z.string().refine(isValidEthiopianDate, 'Use YYYY-MM-DD format');

export const stationReportQuerySchema = z
  .object({
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    format: z.enum(['json', 'csv']).optional(),
    stationId: z.string().trim().optional(),
  })
  .refine((data) => !(data.from && data.to && data.from > data.to), {
    message: 'Start date cannot be later than end date',
    path: ['from'],
  });

export type StationReportQuery = z.infer<typeof stationReportQuerySchema>;

