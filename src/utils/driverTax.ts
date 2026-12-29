import { env } from '../config/env.js';

/**
 * Splits the fares passengers paid for one trip into the tax and what the driver receives.
 * The tax is rounded once on the trip total, so both parts always add up to the total.
 */
export function splitFares(totalCents: number): { taxCents: number; driverCents: number } {
  const taxCents = Math.round((totalCents * env.DRIVER_TAX_PERCENT) / 100);
  return { taxCents, driverCents: totalCents - taxCents };
}
