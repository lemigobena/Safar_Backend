import { z } from 'zod';

export const registerDriverSchema = z.object({
  name: z.string().trim().min(2, 'Driver name is required'),
  phone: z.string().trim().min(7, 'Phone number is required'),
  nationalId: z.string().trim().min(4, 'National ID / FAN is required'),
  licenseNo: z.string().trim().min(4, 'License number is required'),
  licenseExpiry: z.string().min(4, 'License expiry date is required'),
  routePermitExpiry: z.string().min(4, 'Route permit expiry date is required'),
  plateNo: z.string().trim().min(4, 'Vehicle plate number is required'),
  seatCapacity: z.number().int().min(4).max(65),
});

export type RegisterDriverInput = z.infer<typeof registerDriverSchema>;
