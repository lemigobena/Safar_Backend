import { z } from 'zod';

export const vehicleListQuerySchema = z.object({
  status: z.enum(['all', 'passed', 'pending', 'suspended']).optional(),
  search: z.string().trim().max(120).optional(),
  stationId: z.string().trim().optional(),
});

export const vehicleIdParamsSchema = z.object({
  id: z.string().min(1, 'Vehicle ID is required'),
});

export const updateVehicleCapabilitySchema = z
  .object({
    capabilityStatus: z.enum(['passed', 'pending', 'suspended']),
    notes: z.string().trim().max(400).optional(),
  })
  .refine(
    (data) => data.capabilityStatus !== 'suspended' || Boolean(data.notes && data.notes.length > 0),
    {
      message: 'A reason is required when suspending a vehicle',
      path: ['notes'],
    }
  );

export type VehicleListQuery = z.infer<typeof vehicleListQuerySchema>;
export type UpdateVehicleCapabilityInput = z.infer<typeof updateVehicleCapabilitySchema>;

