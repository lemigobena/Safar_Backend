import type { Request, RequestHandler, Response } from 'express';
import {
  handleUssdRequest,
  type UssdResponsePayload,
} from '../../adapters/ussdSms.adapter.js';
import { db } from '../../config/db.js';
import { Errors, sendSuccess } from '../../utils/response.js';
import type { UssdSessionInput, UssdSimulatorInput } from './ussd.schema.js';

function sendUssdResponse(req: Request, res: Response, result: UssdResponsePayload): void {
  const acceptHeader = req.headers.accept ?? '';
  if (acceptHeader.includes('text/plain') && !acceptHeader.includes('application/json')) {
    res.status(200).type('text/plain; charset=utf-8').send(result.response);
    return;
  }

  sendSuccess(res, result, 200);
}

export const ussdHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as UssdSessionInput;
  const result = await handleUssdRequest(input);
  sendUssdResponse(req, res, result);
};

export const ussdSimulatorHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized('AUTH_REQUIRED', 'Authentication required');
  }

  const driver = await db.orm.public.Driver.where({ id: req.user.id }).first();
  if (!driver) {
    throw Errors.unauthorized('AUTH_TOKEN_INVALID', 'Authenticated driver account not found');
  }
  if (!driver.isActive) {
    throw Errors.forbidden('ACCOUNT_DISABLED', 'This driver account has been deactivated');
  }

  const input = (req.validated?.body ?? req.body) as UssdSimulatorInput;
  const result = await handleUssdRequest({
    sessionId: input.sessionId,
    phoneNumber: driver.phone,
    text: input.text,
    serviceCode: input.serviceCode,
  });
  sendUssdResponse(req, res, result);
};

export const passengerUssdSimulatorHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized('AUTH_REQUIRED', 'Authentication required');
  }

  const passenger = await db.orm.public.Passenger.where({ id: req.user.id }).first();
  if (!passenger) {
    throw Errors.unauthorized('AUTH_TOKEN_INVALID', 'Authenticated passenger account not found');
  }
  if (!passenger.isActive) {
    throw Errors.forbidden('ACCOUNT_DISABLED', 'This passenger account has been deactivated');
  }

  const input = (req.validated?.body ?? req.body) as UssdSimulatorInput;
  if (input.serviceCode.trim() === '*842*4#') {
    throw Errors.forbidden(
      'DRIVER_USSD_FORBIDDEN',
      'Passengers cannot invoke the *842*4# driver USSD shortcut',
    );
  }

  const result = await handleUssdRequest({
    sessionId: input.sessionId,
    phoneNumber: passenger.phone,
    text: input.text,
    serviceCode: '*842#',
  });
  sendUssdResponse(req, res, result);
};
