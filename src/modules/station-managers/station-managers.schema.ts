import { z } from 'zod';

const ETH_PHONE_RE = /^(?:\+251|0)[79]\d{8}$/;

export const operatorListQuerySchema = z.object({
  status: z.enum(['all', 'active', 'suspended']).optional(),
  search: z.string().trim().max(120).optional(),
  stationId: z.string().trim().optional(),
});

export const operatorIdParamsSchema = z.object({
  id: z.string().min(1, 'Operator ID is required'),
});

export const createOperatorSchema = z.object({
  name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  email: z.string().trim().email('Valid email is required'),
  phone: z
    .string()
    .trim()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .refine((v) => ETH_PHONE_RE.test(v), 'Enter a valid Ethiopian phone number (e.g. +251911223344)'),
  password: z.string().min(6, 'Password must be at least 6 characters').optional(),
});

export const updateOperatorSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    phone: z
      .string()
      .trim()
      .transform((v) => v.replace(/[\s-]/g, ''))
      .refine((v) => ETH_PHONE_RE.test(v), 'Enter a valid Ethiopian phone number')
      .optional(),
    isActive: z.boolean().optional(),
    suspendedReason: z.string().trim().max(300).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.phone !== undefined ||
      data.isActive !== undefined ||
      data.suspendedReason !== undefined,
    { message: 'Provide at least one field to update' }
  );

export type OperatorListQuery = z.infer<typeof operatorListQuerySchema>;
export type CreateOperatorInput = z.infer<typeof createOperatorSchema>;
export type UpdateOperatorInput = z.infer<typeof updateOperatorSchema>;

