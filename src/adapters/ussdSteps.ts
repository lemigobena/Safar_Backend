import { addDaysToEthiopianDate, isValidEthiopianDate } from '../utils/ethiopianTime.js';

const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const PLAIN_POSITIVE_INT_REGEX = /^[1-9]\d*$/;
const CLOCK_REGEX = /^\d{3,4}$/;
const DAY_MONTH_REGEX = /^\d{4}$/;
const MAX_WRONG_ATTEMPTS = 3;
const MAX_ADVANCE_DAYS = 60;
const MS_PER_DAY = 86_400_000;

export class UssdPrompt extends Error {
  public readonly response: string;

  constructor(response: string) {
    super(response);
    this.name = 'UssdPrompt';
    this.response = response;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class UssdTooManyErrors extends Error {
  constructor(message = 'Too many invalid USSD inputs') {
    super(message);
    this.name = 'UssdTooManyErrors';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class UssdRetry {
  public readonly message: string | undefined;

  constructor(message?: string) {
    this.message = message;
  }
}

export class UssdSteps {
  private readonly tokens: readonly string[];
  private readonly texts: { wrongChoice: string };
  private cursor = 0;

  constructor(tokens: readonly string[], texts: { wrongChoice: string }) {
    this.tokens = tokens;
    this.texts = texts;
  }

  public remainingTokens(): readonly string[] {
    return this.tokens.slice(this.cursor);
  }

  public ask<T>(prompt: string, parse: (token: string) => T | UssdRetry): T {
    let wrongCount = 0;
    let lastErrorMessage: string | null = null;

    while (this.cursor < this.tokens.length) {
      const token = this.tokens[this.cursor];
      if (token === undefined) {
        break;
      }
      this.cursor += 1;

      const parsed = parse(token);
      if (parsed instanceof UssdRetry) {
        wrongCount += 1;
        if (wrongCount >= MAX_WRONG_ATTEMPTS) {
          throw new UssdTooManyErrors();
        }
        lastErrorMessage = parsed.message ?? this.texts.wrongChoice;
        continue;
      }

      return parsed;
    }

    if (lastErrorMessage !== null) {
      throw new UssdPrompt(`${lastErrorMessage}\n${prompt}`);
    }
    throw new UssdPrompt(prompt);
  }
}

export function parseChoice(max: number): (token: string) => number | UssdRetry {
  return (token: string) => {
    if (!Number.isInteger(max) || max < 1) {
      return new UssdRetry();
    }
    if (!PLAIN_POSITIVE_INT_REGEX.test(token)) {
      return new UssdRetry();
    }
    const num = Number(token);
    if (!Number.isSafeInteger(num) || num < 1 || num > max) {
      return new UssdRetry();
    }
    return num;
  };
}

export function parseClock(token: string): { hour: number; minute: number } | null {
  if (!CLOCK_REGEX.test(token)) {
    return null;
  }
  const splitIdx = token.length === 3 ? 1 : 2;
  const hour = Number(token.slice(0, splitIdx));
  const minute = Number(token.slice(splitIdx));
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return { hour, minute };
}

export function parseDayMonth(token: string, todayEat: string): string | null {
  if (!DAY_MONTH_REGEX.test(token) || !isValidEthiopianDate(todayEat)) {
    return null;
  }

  const todayMatch = CALENDAR_DATE_REGEX.exec(todayEat);
  if (!todayMatch || !todayMatch[1] || !todayMatch[2] || !todayMatch[3]) {
    return null;
  }

  const todayYear = Number(todayMatch[1]);
  const todayMonth = Number(todayMatch[2]);
  const todayDay = Number(todayMatch[3]);

  const day = Number(token.slice(0, 2));
  const month = Number(token.slice(2, 4));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const todayUtcMs = Date.UTC(todayYear, todayMonth - 1, todayDay);
  const maxDateEat = addDaysToEthiopianDate(todayEat, MAX_ADVANCE_DAYS);

  for (const year of [todayYear, todayYear + 1]) {
    const candidate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!isValidEthiopianDate(candidate)) {
      continue;
    }
    if (candidate < todayEat) {
      continue;
    }
    if (candidate > maxDateEat) {
      return null;
    }
    const candidateUtcMs = Date.UTC(year, month - 1, day);
    const diffDays = Math.round((candidateUtcMs - todayUtcMs) / MS_PER_DAY);
    if (diffDays >= 0 && diffDays <= MAX_ADVANCE_DAYS) {
      return candidate;
    }
    return null;
  }

  return null;
}
