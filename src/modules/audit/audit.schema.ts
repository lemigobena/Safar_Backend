import { z } from 'zod';

export const auditListQuerySchema = z
  .object({
    cursor: z
      .string()
      .trim()
      .regex(/^\d+$/, 'cursor must be a numeric audit log ID')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(25),
    entityType: z.string().trim().min(1).max(80).optional(),
    entityId: z.string().trim().min(1).max(120).optional(),
    action: z.string().trim().min(1).max(120).optional(),
    actorRole: z.string().trim().min(1).max(60).optional(),
    actorId: z.string().trim().min(1).max(120).optional(),
    channel: z.string().trim().min(1).max(40).optional(),
    search: z.string().trim().min(1).max(160).optional(),
    severity: z.enum(['error', 'warning', 'success', 'info']).optional(),
    sort: z.enum(['desc', 'asc']).optional().default('desc'),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const auditIdParamsSchema = z
  .object({
    id: z.string().trim().regex(/^\d+$/, 'Audit ID must be a numeric identifier'),
  })
  .strict();

export type AuditListQuery = z.infer<typeof auditListQuerySchema>;
