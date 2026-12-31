import { z } from 'zod';
import { getEthiopianDayBounds, isValidEthiopianDate } from '../../utils/ethiopianTime.js';
import { ethiopianPhoneSchema } from '../auth/auth.schema.js';

/** Licences and permits are valid until the end of the printed day. */
const expiryDate = (label: string) =>
  z
    .string()
    .trim()
    .refine(isValidEthiopianDate, `${label} must be a valid date (YYYY-MM-DD)`)
    .transform((date) => new Date(getEthiopianDayBounds(date).end.getTime() - 1));

export const registerDriverSchema = z.object({
  name: z.string().trim().min(2, 'Driver name is required'),
  phone: ethiopianPhoneSchema,
  nationalId: z.string().trim().min(4, 'National ID / FAN is required'),
  licenseNo: z.string().trim().min(4, 'License number is required'),
  licenseExpiry: expiryDate('License expiry date'),
  routePermitExpiry: expiryDate('Route permit expiry date'),
  plateNo: z.string().trim().min(4, 'Vehicle plate number is required'),
  seatCapacity: z.number().int().min(4).max(65),
});

export type RegisterDriverInput = z.infer<typeof registerDriverSchema>;
