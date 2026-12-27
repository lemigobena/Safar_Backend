import { db } from '../config/db.js';
import type { LanguageCode } from '../utils/jwt.js';
import { normalizeEthiopianPhone } from '../utils/response.js';
import { runWithUssdIdempotency } from '../utils/ussdIdempotency.js';
import { runDriverMenu } from './ussdDriverMenu.js';
import {
  parseChoice,
  UssdBack,
  UssdPrompt,
  UssdRetry,
  UssdSteps,
  UssdTooManyErrors,
} from './ussdSteps.js';
import {
  LANG_MENU_PROMPT,
  makeUssdResponse,
  translateKnownUssdError,
  USSD_STRINGS,
  type UssdRequestInput,
  type UssdResponsePayload,
  ussdStepTexts,
} from './ussdTexts.js';

export {
  clearRecentSimulatedSms,
  type DispatchedSms,
  type DriverTripAlertSmsParams,
  formatDriverTripAlertSms,
  formatDriverTripAnnouncedSms,
  getRecentSimulatedSms,
  sendSms,
  type SendSmsParams,
  setSmsSenderOverride,
  translateDriverTripAlertReason,
} from './sms.js';
export {
  translateKnownUssdError,
  type UssdRequestInput,
  type UssdResponsePayload,
} from './ussdTexts.js';

function redactPhoneNumbers(text: string): string {
  return text.replace(/\+?\d[\d\s()-]{6,}\d/g, '[redacted]');
}

function logUssdError(context: string, sessionId: string, serviceCode: string, err: unknown): void {
  const rawMessage = err instanceof Error ? err.message : String(err);
  console.error(`[UssdAdapter] ${context}`, {
    sessionId,
    serviceCode,
    error: redactPhoneNumbers(rawMessage),
  });
}

function resolveLanguageChoice(token: string): LanguageCode | null {
  if (token === '1') return 'EN';
  if (token === '2') return 'AM';
  if (token === '3') return 'AO';
  return null;
}

class UnexpectedUssdError extends Error {
  public readonly lang: LanguageCode;
  public readonly causeError: unknown;

  constructor(lang: LanguageCode, causeError: unknown) {
    super('Unexpected USSD error');
    this.lang = lang;
    this.causeError = causeError;
  }
}

async function executeUssdRequest(
  input: UssdRequestInput,
  normalizedPhone: string,
  serviceCode: string,
  rawText: string,
): Promise<UssdResponsePayload> {
  let parts: readonly string[] = rawText === '' ? [] : rawText.split('*');
  while (true) {
    try {
      return await replayUssdSession(input, normalizedPhone, serviceCode, parts);
    } catch (err) {
      const cause = err instanceof UnexpectedUssdError ? err.causeError : err;
      // Each Back removes at least its own key, so this always ends.
      if (!(cause instanceof UssdBack)) throw err;
      parts = cause.apply(parts);
    }
  }
}

async function replayUssdSession(
  input: UssdRequestInput,
  normalizedPhone: string,
  serviceCode: string,
  parts: readonly string[],
): Promise<UssdResponsePayload> {
  const isDirectDriverShortcut = serviceCode === '*842*4#';

  if (isDirectDriverShortcut) {
    let lang: LanguageCode = 'EN';
    try {
      const driver = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
      lang = driver?.preferredLang ?? 'EN';
      const t = USSD_STRINGS[lang];

      if (!driver || !driver.isActive) {
        return makeUssdResponse(input.sessionId, 'END', t.driverNotRegistered, lang);
      }

      return await runDriverMenu({
        driver,
        tokens: parts,
        lang,
        t,
        sessionId: input.sessionId,
        now: new Date(),
      });
    } catch (err) {
      const translated = translateKnownUssdError(err, lang);
      if (translated !== null) {
        return makeUssdResponse(input.sessionId, 'END', translated, lang);
      }
      throw new UnexpectedUssdError(lang, err);
    }
  }

  const langSteps = new UssdSteps(parts, { wrongChoice: USSD_STRINGS.EN.wrongChoice });
  let lang: LanguageCode;
  try {
    lang = langSteps.ask(
      LANG_MENU_PROMPT,
      (token) => resolveLanguageChoice(token) ?? new UssdRetry(),
    );
  } catch (err) {
    if (err instanceof UssdPrompt) {
      return makeUssdResponse(input.sessionId, 'CON', err.response, 'EN');
    }
    if (err instanceof UssdTooManyErrors) {
      return makeUssdResponse(input.sessionId, 'END', USSD_STRINGS.EN.invalidOption, 'EN');
    }
    throw new UnexpectedUssdError('EN', err);
  }

  const t = USSD_STRINGS[lang];
  const menuSteps = langSteps.continueWith(ussdStepTexts(t));

  try {
    const mainSelection = menuSteps.ask(t.mainMenu, parseChoice(4));
    if (mainSelection !== 4) {
      return makeUssdResponse(input.sessionId, 'END', t.passengerWebHint, lang);
    }

    const driver = await db.orm.public.Driver.where({ phone: normalizedPhone }).first();
    if (!driver || !driver.isActive) {
      return makeUssdResponse(input.sessionId, 'END', t.driverNotRegistered, lang);
    }

    return await runDriverMenu({
      driver,
      tokens: menuSteps,
      lang,
      t,
      sessionId: input.sessionId,
      now: new Date(),
    });
  } catch (err) {
    if (err instanceof UssdPrompt) {
      return makeUssdResponse(input.sessionId, 'CON', err.response, lang);
    }
    if (err instanceof UssdTooManyErrors) {
      return makeUssdResponse(input.sessionId, 'END', t.invalidOption, lang);
    }
    const translated = translateKnownUssdError(err, lang);
    if (translated !== null) {
      return makeUssdResponse(input.sessionId, 'END', translated, lang);
    }
    throw new UnexpectedUssdError(lang, err);
  }
}

export async function handleUssdRequest(input: UssdRequestInput): Promise<UssdResponsePayload> {
  const normalizedPhone = normalizeEthiopianPhone(input.phoneNumber);
  const serviceCode = input.serviceCode.trim();
  const rawText = input.text;

  const run = () => executeUssdRequest(input, normalizedPhone, serviceCode, rawText);

  try {
    if (rawText !== '') {
      return await runWithUssdIdempotency(
        {
          normalizedPhone,
          sessionId: input.sessionId,
          serviceCode,
          text: rawText,
        },
        run,
      );
    }
    return await run();
  } catch (err) {
    const lang = err instanceof UnexpectedUssdError ? err.lang : 'EN';
    const cause = err instanceof UnexpectedUssdError ? err.causeError : err;
    logUssdError('Unexpected USSD error', input.sessionId, serviceCode, cause);
    return makeUssdResponse(input.sessionId, 'END', USSD_STRINGS[lang].genericError, lang);
  }
}
