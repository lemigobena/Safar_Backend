import { z } from 'zod';

export const createSettlementSchema = z.object({
  tripId: z.string().min(1, 'tripId is required'),
  method: z
    .enum(['Cash at Mercato Counter 01', 'Telebirr Commercial Settlement', 'CBE Birr Direct Transfer'])
    .default('Cash at Mercato Counter 01'),
});

export type CreateSettlementInput = z.infer<typeof createSettlementSchema>;
