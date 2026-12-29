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
  preferredLanguage: z.enum(['EN', 'AM', 'AO']).optional(),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128).optional(),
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
    preferredLanguage: z.enum(['EN', 'AM', 'AO']).optional(),
    isActive: z.boolean().optional(),
    suspendedReason: z.string().trim().max(300).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.phone !== undefined ||
      data.preferredLanguage !== undefined ||
      data.isActive !== undefined ||
      data.suspendedReason !== undefined,
    { message: 'Provide at least one field to update' }
  );

export const resetOperatorPasswordSchema = z.object({
  newPassword: z.string().min(6, 'Password must be at least 6 characters').max(128),
});

export const tariffIdParamsSchema = z.object({
  id: z.string().min(1, 'Route tariff ID is required'),
});

export const createTariffSchema = z.object({
  destination: z.string().trim().min(2, 'Destination must be at least 2 characters').max(120),
  stops: z.number().int().min(0, 'Stops must be 0 or more').max(50, 'Stops cannot exceed 50'),
  officialFareEtb: z
    .number()
    .finite()
    .positive('Fare must be greater than 0')
    .max(10_000, 'Fare cannot exceed 10,000 ETB'),
  reason: z.string().trim().max(300).optional(),
});

export const updateTariffSchema = z
  .object({
    officialFareEtb: z
      .number()
      .finite()
      .positive('Fare must be greater than 0')
      .max(10_000, 'Fare cannot exceed 10,000 ETB')
      .optional(),
    stops: z.number().int().min(0).max(50).optional(),
    isActive: z.boolean().optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .refine(
    (data) =>
      data.officialFareEtb !== undefined ||
      data.stops !== undefined ||
      data.isActive !== undefined,
    { message: 'Provide at least one field to update' },
  );

export const changeManagerPasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(6, 'New password must be at least 6 characters').max(128),
});

export type OperatorListQuery = z.infer<typeof operatorListQuerySchema>;
export type CreateOperatorInput = z.infer<typeof createOperatorSchema>;
export type UpdateOperatorInput = z.infer<typeof updateOperatorSchema>;
export type ResetOperatorPasswordInput = z.infer<typeof resetOperatorPasswordSchema>;
export type CreateTariffInput = z.infer<typeof createTariffSchema>;
export type UpdateTariffInput = z.infer<typeof updateTariffSchema>;
export type ChangeManagerPasswordInput = z.infer<typeof changeManagerPasswordSchema>;

