import type { RequestHandler } from 'express';
import type { MobileMoneyProvider } from '../../adapters/mobileMoney.adapter.js';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  InitiatePaymentInput,
  SimulatePaymentConfirmInput,
  TxRefParams,
} from './payments.schema.js';
import {
  getPassengerRefunds,
  getPaymentStatusForPassenger,
  initiatePassengerPayment,
  processMobileMoneyWebhook,
  simulatePassengerPaymentConfirm,
} from './payments.service.js';

function readWebhookSignature(headers: Record<string, unknown>): string | undefined {
  const candidate =
    headers['x-signature'] ??
    headers['x-telebirr-signature'] ??
    headers['x-cbe-signature'] ??
    headers['x-webhook-signature'];

  if (typeof candidate === 'string') return candidate;
  if (Array.isArray(candidate) && typeof candidate[0] === 'string') {
    return candidate[0];
  }
  return undefined;
}

export const initiatePaymentHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as InitiatePaymentInput;
  const result = await initiatePassengerPayment(input, {
    id: req.user.id,
    phone: req.user.phone,
  });
  sendSuccess(res, result, 201);
};

export const getPaymentStatusHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const { txRef } = (req.validated?.params ?? req.params) as TxRefParams;
  const result = await getPaymentStatusForPassenger(txRef, req.user.id);
  sendSuccess(res, result, 200);
};

export const getRefundsHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const refunds = await getPassengerRefunds(req.user.id);
  sendSuccess(res, refunds, 200);
};

export const simulatePaymentConfirmHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const { txRef } = (req.validated?.params ?? req.params) as TxRefParams;
  const input = (req.validated?.body ?? req.body) as SimulatePaymentConfirmInput;
  const result = await simulatePassengerPaymentConfirm(txRef, req.user.id, input);
  sendSuccess(res, result, 200);
};

function makeWebhookHandler(provider: MobileMoneyProvider): RequestHandler {
  return async (req, res) => {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const signatureHeader = readWebhookSignature(req.headers);

    const result = await processMobileMoneyWebhook({
      provider,
      rawBody,
      signatureHeader,
      body: req.body,
    });

    sendSuccess(res, result, 200);
  };
}

export const telebirrWebhookHandler = makeWebhookHandler('TELEBIRR');
export const cbeBirrWebhookHandler = makeWebhookHandler('CBE_BIRR');
