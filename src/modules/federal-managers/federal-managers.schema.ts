import { z } from 'zod';
import { isValidEthiopianDate } from '../../utils/ethiopianTime.js';
import { ethiopianPhoneSchema, languageCodeSchema } from '../auth/auth.schema.js';

const MAX_REPORT_DAYS = 366;
const DAY_MS = 86_400_000;

const calendarDate = z.string().refine(isValidEthiopianDate, 'Use a valid date in YYYY-MM-DD format');

export const registerRegionalManagerSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name is required').max(120),
    phone: ethiopianPhoneSchema,
    email: z.string().trim().email('Enter a valid email address').max(254).toLowerCase(),
    regionId: z.string().trim().min(1, 'Region is required').max(64),
    preferredLang: languageCodeSchema.optional().default('EN'),
  })
  .strict();

export const regionalManagerParamsSchema = z.object({ managerId: z.string().trim().min(1).max(64) });

export const suspendRegionalManagerSchema = z
  .object({ reason: z.string().trim().min(1, 'A reason is required').max(500) })
  .strict();

export const federalReportQuerySchema = z
  .object({
    from: calendarDate,
    to: calendarDate,
    regionId: z.string().trim().max(64).optional(),
  })
  .refine(({ from, to }) => from <= to, {
    message: 'Start date cannot be later than end date',
    path: ['from'],
  })
  .refine(({ from, to }) => (Date.parse(to) - Date.parse(from)) / DAY_MS < MAX_REPORT_DAYS, {
    message: `A report can cover at most ${MAX_REPORT_DAYS} days`,
    path: ['to'],
  });

export type RegisterRegionalManagerInput = z.infer<typeof registerRegionalManagerSchema>;
export type RegionalManagerParams = z.infer<typeof regionalManagerParamsSchema>;
export type SuspendRegionalManagerInput = z.infer<typeof suspendRegionalManagerSchema>;
export type FederalReportQuery = z.infer<typeof federalReportQuerySchema>;
