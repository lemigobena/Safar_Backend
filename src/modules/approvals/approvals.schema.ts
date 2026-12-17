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

export type CreateApprovalInput = z.infer<typeof createApprovalSchema>;
