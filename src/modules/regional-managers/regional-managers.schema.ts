import { z } from 'zod';

const ETH_PHONE_RE = /^\+251[79]\d{8}$/;

export const stationIdParamsSchema = z.object({
  stationId: z.string().min(1, 'Station ID is required'),
});

export const assignStationManagerSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name is required').max(120),
    email: z.string().trim().email('Valid email is required').toLowerCase(),
    phone: z
      .string()
      .trim()
      .refine((v) => ETH_PHONE_RE.test(v), 'Phone must match +2519XXXXXXXX or +2517XXXXXXXX.'),
    preferredLang: z.enum(['EN', 'AM', 'AO']).default('EN'),
    password: z.string().min(6, 'Password must be at least 6 characters').optional(),
  })
  .strict();

export const removeStationManagerSchema = z
  .object({
    reason: z.string().trim().min(1, 'Reason is required for audit trail.').max(500),
  })
  .strict();

export const flagsQuerySchema = z.object({
  period: z.enum(['today', '7d', '30d', '1h']).optional().default('7d'),
});

export const reportsQuerySchema = z.object({
  type: z
    .enum(['departures', 'utilization', 'revenue', 'refunds', 'flagged', 'managers', 'audit'])
    .optional()
    .default('departures'),
  period: z.enum(['today', '7d', '30d']).optional().default('30d'),
  stationId: z.string().trim().optional(),
});

export type AssignStationManagerInput = z.infer<typeof assignStationManagerSchema>;
export type RemoveStationManagerInput = z.infer<typeof removeStationManagerSchema>;
export type FlagsQuery = z.infer<typeof flagsQuerySchema>;
export type ReportsQuery = z.infer<typeof reportsQuerySchema>;

