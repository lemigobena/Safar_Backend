import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type {
  ChangePinInput,
  DeveloperLoginInput,
  FederalLoginInput,
  LoginInput,
  PhoneLoginInput,
  RegionalLoginInput,
  UpdateLanguageInput,
} from './auth.schema.js';
import {
  changeDriverPin,
  getAuthenticatedDeveloperProfile,
  getAuthenticatedDriverProfile,
  getAuthenticatedFederalManagerProfile,
  getAuthenticatedPassengerProfile,
  getAuthenticatedRegionalManagerProfile,
  loginByRole,
  loginDeveloper,
  loginDriver,
  loginFederalManager,
  loginRegionalManager,
  loginStationOperator,
  updateAuthenticatedLanguage,
} from './auth.service.js';

export const loginHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as LoginInput;
  if ('identifier' in input) {
    const result = await loginStationOperator(input);
    sendSuccess(res, result, 200);
    return;
  }
  const result = await loginByRole(input);
  sendSuccess(res, result, 200);
};

export const driverLoginHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as PhoneLoginInput;
  const result = await loginDriver(input);
  sendSuccess(res, result, 200);
};

export const developerLoginHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as DeveloperLoginInput;
  const result = await loginDeveloper(input);
  sendSuccess(res, result, 200);
};

export const federalLoginHandler: RequestHandler = async (req, res) => {
  const input = req.validated!.body as FederalLoginInput;
  sendSuccess(res, await loginFederalManager(input), 200);
};

export const regionalLoginHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as RegionalLoginInput;
  const result = await loginRegionalManager(input);
  sendSuccess(res, result, 200);
};

export const meHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }

  if (req.user.role === 'DRIVER') {
    const profile = await getAuthenticatedDriverProfile(req.user.id);
    sendSuccess(res, { role: req.user.role, user: profile }, 200);
    return;
  }

  if (req.user.role === 'PASSENGER') {
    const profile = await getAuthenticatedPassengerProfile(req.user.id);
    sendSuccess(res, { role: req.user.role, user: profile }, 200);
    return;
  }

  if (req.user.role === 'DEVELOPER') {
    const profile = await getAuthenticatedDeveloperProfile(req.user.id);
    sendSuccess(res, { role: req.user.role, user: profile }, 200);
    return;
  }

  if (req.user.role === 'FEDERAL_MANAGER') {
    const profile = await getAuthenticatedFederalManagerProfile(req.user.id);
    sendSuccess(res, { role: req.user.role, user: profile }, 200);
    return;
  }

  if (req.user.role === 'REGIONAL_MANAGER') {
    const profile = await getAuthenticatedRegionalManagerProfile(req.user.id);
    sendSuccess(res, { role: req.user.role, user: profile }, 200);
    return;
  }

  sendSuccess(
    res,
    {
      role: req.user.role,
      user: {
        id: req.user.id,
        name: req.user.name,
        phone: req.user.phone,
        ...(req.user.email !== undefined ? { email: req.user.email } : {}),
        ...(req.user.stationId !== undefined ? { stationId: req.user.stationId } : {}),
        preferredLang: req.user.preferredLang,
      },
    },
    200,
  );
};

export const updateLanguageHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }

  const input = (req.validated?.body ?? req.body) as UpdateLanguageInput;
  const updated = await updateAuthenticatedLanguage(req.user.id, req.user.role, input);
  sendSuccess(res, updated, 200);
};

export const changePinHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }

  const input = (req.validated?.body ?? req.body) as ChangePinInput;
  await changeDriverPin(req.user.id, input);
  sendSuccess(res, { changed: true }, 200);
};

export const logoutHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }

  await logAudit({
    entityType: req.user.role === 'DEVELOPER' ? 'Developer' : req.user.role,
    entityId: req.user.id,
    action: `${req.user.role}_LOGGED_OUT`,
    actorId: req.user.id,
    actorRole: req.user.role,
    channel: 'Web',
  });

  sendSuccess(res, { loggedOut: true }, 200);
};
