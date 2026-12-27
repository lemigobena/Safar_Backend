import { addDaysToEthiopianDate, getEthiopianDate } from './ethiopianTime.js';

/** How many Ethiopian calendar days ahead a trip may be announced (app, USSD and API). */
export const MAX_ADVANCE_DAYS = 60;

/** Whether `departure` is on a later Ethiopian day than `from` plus the advance limit. */
export function isBeyondAdvanceWindow(departure: Date, from: Date): boolean {
  const lastDay = addDaysToEthiopianDate(getEthiopianDate(from), MAX_ADVANCE_DAYS);
  return getEthiopianDate(departure) > lastDay;
}
