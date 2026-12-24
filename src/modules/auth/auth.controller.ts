import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import { logAudit } from '../audit/audit.service.js';
import type { DeveloperLoginInput, LoginInput } from './auth.schema.js';
import {
  getAuthenticatedDeveloperProfile,
  getAuthenticatedPassengerProfile,
  loginDeveloper,
  loginPassenger,
} from './auth.service.js';

export const loginHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as LoginInput;
  const result = await loginPassenger(input);
  sendSuccess(res, result, 200);
};

export const developerLoginHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as DeveloperLoginInput;
  const result = await loginDeveloper(input);
  sendSuccess(res, result, 200);
};

export const meHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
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

  sendSuccess(
    res,
    {
      role: req.user.role,
      user: {
        id: req.user.id,
        name: req.user.name,
        phone: req.user.phone,
        preferredLang: req.user.preferredLang,
      },
    },
    200,
  );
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
