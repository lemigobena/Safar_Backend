export const EAT_OFFSET_MS = 3 * 60 * 60 * 1000;
const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

interface CalendarDateParts {
  year: number;
  month: number;
  day: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function pad4(value: number): string {
  return String(value).padStart(4, '0');
}

function formatCalendarDate(year: number, month: number, day: number): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

function makeUtcMs(year: number, month: number, day: number, hour = 0, minute = 0): number {
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  probe.setUTCHours(hour, minute, 0, 0);
  return probe.getTime();
}

function parseCalendarDate(dateStr: string): CalendarDateParts | null {
  const match = CALENDAR_DATE_REGEX.exec(dateStr);
  if (!match) return null;

  const yearStr = match[1];
  const monthStr = match[2];
  const dayStr = match[3];
  if (!yearStr || !monthStr || !dayStr) return null;

  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

function requireValidCalendarDate(dateStr: string): CalendarDateParts {
  const parsed = parseCalendarDate(dateStr);
  if (!parsed) {
    throw new Error(`Invalid Ethiopian calendar date: ${dateStr}`);
  }
  return parsed;
}

function toShiftedEatDate(instant: Date): Date {
  const ms = instant.getTime();
  if (Number.isNaN(ms)) {
    throw new Error('Invalid Date instant');
  }
  return new Date(ms + EAT_OFFSET_MS);
}

/** Returns true when `dateStr` is a valid Gregorian `YYYY-MM-DD` calendar date. */
export function isValidEthiopianDate(dateStr: string): boolean {
  return parseCalendarDate(dateStr) !== null;
}

/** Returns the Ethiopian calendar date (`YYYY-MM-DD`, UTC+3) for `instant`. */
export function getEthiopianDate(instant: Date): string {
  const shifted = toShiftedEatDate(instant);
  return formatCalendarDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
}

/** Returns the Ethiopian 24-hour clock hour (`0`–`23`, UTC+3) for `instant`. */
export function getEthiopianHour(instant: Date): number {
  return toShiftedEatDate(instant).getUTCHours();
}

/** Adds `days` (positive, zero, or negative) to a `YYYY-MM-DD` calendar date. */
export function addDaysToEthiopianDate(dateStr: string, days: number): string {
  if (!Number.isInteger(days)) {
    throw new Error(`days must be an integer, got: ${days}`);
  }
  const { year, month, day } = requireValidCalendarDate(dateStr);
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day + days);
  return formatCalendarDate(
    probe.getUTCFullYear(),
    probe.getUTCMonth() + 1,
    probe.getUTCDate(),
  );
}

/** Converts an Ethiopian calendar date (`YYYY-MM-DD`) and clock hour/minute (UTC+3) to a UTC `Date` instant. */
export function ethiopianDateHourToInstant(dateStr: string, hour: number, minute = 0): Date {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new Error(`hour must be an integer between 0 and 23, got: ${hour}`);
  }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error(`minute must be an integer between 0 and 59, got: ${minute}`);
  }
  const { year, month, day } = requireValidCalendarDate(dateStr);
  return new Date(makeUtcMs(year, month, day, hour, minute) - EAT_OFFSET_MS);
}

/** Returns the inclusive start and exclusive end instants for an Ethiopian calendar day (`YYYY-MM-DD`). */
export function getEthiopianDayBounds(dateStr: string): {
  date: string;
  start: Date;
  end: Date;
} {
  const start = ethiopianDateHourToInstant(dateStr, 0, 0);
  const nextDate = addDaysToEthiopianDate(dateStr, 1);
  const end = ethiopianDateHourToInstant(nextDate, 0, 0);
  return { date: dateStr, start, end };
}

/** Formats `instant` in Ethiopian time as `YYYY-MM-DD HH:mm EAT`. */
export function formatEthiopianDateTime(instant: Date): string {
  const shifted = toShiftedEatDate(instant);
  const datePart = formatCalendarDate(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
  const hourPart = pad2(shifted.getUTCHours());
  const minutePart = pad2(shifted.getUTCMinutes());
  return `${datePart} ${hourPart}:${minutePart} EAT`;
}

/** Returns the 2-hour Ethiopian time window bucket (`key` and `label`) for `instant`. */
export function getEthiopianWindowSlot(instant: Date): { key: string; label: string } {
  const hour = getEthiopianHour(instant);
  const bucketStart = Math.floor(hour / 2) * 2;
  const bucketEnd = Math.min(bucketStart + 2, 24);
  const startStr = pad2(bucketStart);
  const endStr = pad2(bucketEnd);
  return {
    key: `${startStr}-${endStr}`,
    label: `${startStr}–${endStr}h`,
  };
}
