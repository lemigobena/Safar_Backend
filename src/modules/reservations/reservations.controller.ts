import type { RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  HoldReservationInput,
  ReleaseReservationParams,
} from './reservations.schema.js';
import { releaseReservationInputSchema } from './reservations.schema.js';
import {
  holdSeatForPassenger,
  releaseReservationForPassenger,
} from './reservations.service.js';

export const holdSeatHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const input = (req.validated?.body ?? req.body) as HoldReservationInput;
  const result = await holdSeatForPassenger(input, req.user.id);
  sendSuccess(res, result, 201);
};

export const releaseSeatHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }

  const candidate = {
    ...(typeof req.query === 'object' && req.query !== null ? req.query : {}),
    ...(typeof req.body === 'object' && req.body !== null ? req.body : {}),
  };

  const parsed = releaseReservationInputSchema.safeParse(candidate);
  if (!parsed.success) {
    throw Errors.badRequest(
      'VALIDATION_ERROR',
      'Request validation failed',
      parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }

  const result = await releaseReservationForPassenger(parsed.data, req.user.id);
  sendSuccess(res, result, 200);
};

export const releaseSeatByIdHandler: RequestHandler = async (req, res) => {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const { id } = (req.validated?.params ?? req.params) as ReleaseReservationParams;
  const result = await releaseReservationForPassenger(
    { reservationId: id },
    req.user.id,
  );
  sendSuccess(res, result, 200);
};
