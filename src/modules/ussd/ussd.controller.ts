import type { RequestHandler } from 'express';
import { handleUssdRequest } from '../../adapters/ussdSms.adapter.js';
import { sendSuccess } from '../../utils/response.js';
import type { UssdSessionInput } from './ussd.schema.js';

export const ussdHandler: RequestHandler = async (req, res) => {
  const input = (req.validated?.body ?? req.body) as UssdSessionInput;
  const result = await handleUssdRequest(input);

  const acceptHeader = req.headers.accept ?? '';
  if (acceptHeader.includes('text/plain') && !acceptHeader.includes('application/json')) {
    res.status(200).type('text/plain; charset=utf-8').send(result.response);
    return;
  }

  sendSuccess(res, result, 200);
};
