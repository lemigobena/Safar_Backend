import { getEthiopianDate } from './ethiopianTime.js';

const UNIQUE_VIOLATION = '23505';
const MAX_ATTEMPTS = 5;

function isUniqueViolation(err: unknown): boolean {
  for (let e = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if ([(e as { code?: unknown }).code, (e as { sqlState?: unknown }).sqlState].includes(UNIQUE_VIOLATION)) {
      return true;
    }
  }
  return false;
}

/** The next code after the highest one in use, e.g. "APR-2026-0420" after "APR-2026-0419". */
export function nextCode(prefix: string, used: readonly (string | null)[]): string {
  let highest = 0;
  for (const code of used) {
    if (!code?.startsWith(prefix)) continue;
    const rest = code.slice(prefix.length);
    if (/^\d+$/.test(rest)) highest = Math.max(highest, Number(rest));
  }
  return `${prefix}${String(highest + 1).padStart(4, '0')}`;
}

export function yearPrefix(name: string, now: Date): string {
  return `${name}-${getEthiopianDate(now).slice(0, 4)}-`;
}

/** Two stations can pick the same next code; the database refuses the second, which then tries again. */
export async function retryOnDuplicate<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || !isUniqueViolation(err)) throw err;
    }
  }
}
