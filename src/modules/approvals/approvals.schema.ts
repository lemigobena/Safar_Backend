import { z } from 'zod';

export const createApprovalSchema = z.object({
  tripId: z.string().min(1, 'tripId is required'),
  capabilityPassed: z.boolean(),
  checks: z
    .object({
      tires: z.boolean(),
      brakes: z.boolean(),
      lights: z.boolean(),
      safetyKit: z.boolean(),
      capacityVerified: z.boolean(),
    })
    .optional(),
  reason: z.string().trim().min(3).optional(),
}).refine((data) => data.capabilityPassed || Boolean(data.reason), {
  message: 'Rejection reason is required when capabilityPassed is false',
  path: ['reason'],
});

export const flaggedListQuerySchema = z.object({
  status: z.enum(['all', 'open', 'resolved', 'escalated']).optional(),
  stationId: z.string().trim().optional(),
});

export const flagIdParamsSchema = z.object({
  id: z.string().min(1, 'Trip or flag ID is required'),
});

export const correctFlagSchema = z.object({
  outcome: z.enum(['resolved', 'escalated']),
  reasonCode: z.enum(['sync_delay', 'emergency', 'operator_missed', 'unauthorized', 'other']),
  note: z.string().trim().min(10, 'Correction note must be at least 10 characters').max(500),
});

export type CreateApprovalInput = z.infer<typeof createApprovalSchema>;
export type FlaggedListQuery = z.infer<typeof flaggedListQuerySchema>;
export type CorrectFlagInput = z.infer<typeof correctFlagSchema>;
