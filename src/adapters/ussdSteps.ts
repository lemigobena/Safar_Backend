import { MAX_ADVANCE_DAYS } from '../utils/advanceWindow.js';
import { addDaysToEthiopianDate, isValidEthiopianDate } from '../utils/ethiopianTime.js';

const CALENDAR_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const PLAIN_POSITIVE_INT_REGEX = /^[1-9]\d*$/;
const CLOCK_REGEX = /^\d{3,4}$/;
const DAY_MONTH_REGEX = /^\d{4}$/;
const MAX_WRONG_ATTEMPTS = 3;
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

/**
 * The driver pressed Back or Menu. Every USSD step replays the whole session, so
 * going back means replaying it without the answers given since that question.
 */
export class UssdBack extends Error {
  private readonly from: number;
  private readonly until: number;

  constructor(from: number, until: number) {
    super('USSD back');
    this.name = 'UssdBack';
    this.from = from;
    this.until = until;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  public apply(tokens: readonly string[]): readonly string[] {
    return [...tokens.slice(0, this.from), ...tokens.slice(this.until)];
  }
}

export const USSD_BACK_KEY = '0';
export const USSD_MENU_KEY = '00';
export const USSD_MORE_KEY = '99';

export interface UssdStepTexts {
  wrongChoice: string;
  /** Labels of the Back and Menu keys; without them these keys do nothing. */
  nav?: { back: string; menu: string } | undefined;
}

/** Where each answered question started, shared by all menus of one session. */
interface UssdTrail {
  starts: number[];
  menuStart: number | null;
}

export class UssdRetry {
  public readonly message: string | undefined;

  constructor(message?: string) {
    this.message = message;
  }
}

export class UssdSteps {
  private readonly tokens: readonly string[];
  private readonly texts: UssdStepTexts;
  private readonly trail: UssdTrail;
  private cursor: number;

  constructor(
    tokens: readonly string[],
    texts: UssdStepTexts,
    parent?: { cursor: number; trail: UssdTrail },
  ) {
    this.tokens = tokens;
    this.texts = texts;
    this.cursor = parent?.cursor ?? 0;
    this.trail = parent?.trail ?? { starts: [], menuStart: null };
  }

  /** The same session, going on in another language or menu. */
  public continueWith(texts: UssdStepTexts): UssdSteps {
    return new UssdSteps(this.tokens, texts, { cursor: this.cursor, trail: this.trail });
  }

  /** The Menu key returns to the next question. */
  public markMenu(): void {
    this.trail.menuStart = this.cursor;
  }

  private withNav(prompt: string, start: number): string {
    const { nav } = this.texts;
    const { starts, menuStart } = this.trail;
    if (!nav || starts.length === 0) return prompt;
    const keys = [`${USSD_BACK_KEY}. ${nav.back}`];
    if (menuStart !== null && start > menuStart) keys.push(`${USSD_MENU_KEY}. ${nav.menu}`);
    return `${prompt}\n${keys.join('  ')}`;
  }

  private navigate(token: string, start: number): void {
    if (!this.texts.nav) return;
    const { starts, menuStart } = this.trail;
    const previous = starts[starts.length - 1];
    if (token === USSD_BACK_KEY && previous !== undefined) {
      throw new UssdBack(previous, this.cursor);
    }
    if (token === USSD_MENU_KEY && menuStart !== null && start > menuStart) {
      throw new UssdBack(menuStart, this.cursor);
    }
  }

  public remainingTokens(): readonly string[] {
    return this.tokens.slice(this.cursor);
  }

  public ask<T>(prompt: string, parse: (token: string) => T | UssdRetry): T {
    const start = this.cursor;
    let wrongCount = 0;
    let lastErrorMessage: string | null = null;

    while (this.cursor < this.tokens.length) {
      const token = this.tokens[this.cursor];
      if (token === undefined) {
        break;
      }
      this.cursor += 1;
      this.navigate(token, start);

      const parsed = parse(token);
      if (parsed instanceof UssdRetry) {
        wrongCount += 1;
        if (wrongCount >= MAX_WRONG_ATTEMPTS) {
          throw new UssdTooManyErrors();
        }
        lastErrorMessage = parsed.message ?? this.texts.wrongChoice;
        continue;
      }

      this.trail.starts.push(start);
      return parsed;
    }

    const fullPrompt = this.withNav(prompt, start);
    if (lastErrorMessage !== null) {
      throw new UssdPrompt(`${lastErrorMessage}\n${fullPrompt}`);
    }
    throw new UssdPrompt(fullPrompt);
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
