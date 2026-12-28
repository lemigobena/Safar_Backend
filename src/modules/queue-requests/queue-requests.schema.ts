import { z } from 'zod';

export const createQueueRequestSchema = z
  .object({
    routeId: z.string().uuid('routeId must be a valid UUID'),
    vehicleId: z.string().uuid('vehicleId must be a valid UUID'),
    plannedDeparture: z.string().datetime({
      offset: true,
      message: 'plannedDeparture must be a valid ISO-8601 datetime with timezone',
    }),
    channel: z.enum(['Mobile', 'USSD']).optional().default('Mobile'),
  })
  .strict();

export const queueRequestIdParamsSchema = z.object({
  id: z.string().uuid('Queue request ID must be a valid UUID'),
});

export const queueRequestListQuerySchema = z.object({
  status: z.enum(['Pending', 'Approved', 'Rejected', 'Cancelled', 'Expired']).optional(),
});

export const cancelQueueRequestSchema = z
  .object({ channel: z.enum(['Mobile', 'USSD']).optional().default('Mobile') })
  .strict();

export const decideQueueRequestSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('Approved') }).strict(),
  z
    .object({
      decision: z.literal('Rejected'),
      reason: z.string().trim().min(2, 'Reason is required').max(300),
    })
    .strict(),
]);

export type CreateQueueRequestInput = z.infer<typeof createQueueRequestSchema>;
export type QueueRequestListQuery = z.infer<typeof queueRequestListQuerySchema>;
export type CancelQueueRequestInput = z.infer<typeof cancelQueueRequestSchema>;
export type DecideQueueRequestInput = z.infer<typeof decideQueueRequestSchema>;
