import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { AppError, sendError } from '../utils/response.js';

export const notFoundHandler: RequestHandler = (req, res) => {
  sendError(
    res,
    404,
    'ROUTE_NOT_FOUND',
    `Endpoint ${req.method} ${req.originalUrl} not found`,
  );
};

interface PgLikeError {
  code?: string;
  constraint?: string;
  cause?: PgLikeError;
  message?: string;
}

function findPgCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const e = err as PgLikeError;
  if (typeof e.code === 'string') return e.code;
  if (e.cause) return findPgCode(e.cause);
  return undefined;
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  if (err instanceof ZodError) {
    sendError(
      res,
      400,
      'VALIDATION_ERROR',
      'Request validation failed',
      err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
    return;
  }

  if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    sendError(res, 400, 'INVALID_JSON', 'Malformed JSON request body');
    return;
  }

  const pgCode = findPgCode(err);
  if (pgCode === '23505') {
    sendError(res, 409, 'UNIQUE_CONFLICT', 'A record with this unique value already exists');
    return;
  }
  if (pgCode === '23503') {
    sendError(res, 409, 'FOREIGN_KEY_CONFLICT', 'Referenced record does not exist or is in use');
    return;
  }
  if (pgCode === '22P02') {
    sendError(res, 400, 'INVALID_INPUT_SYNTAX', 'Invalid identifier or value syntax');
    return;
  }

  const message =
    env.NODE_ENV === 'production'
      ? 'Internal server error'
      : err instanceof Error
        ? err.message
        : 'Internal server error';

  if (env.NODE_ENV !== 'test') {
    console.error('[ErrorHandler]', err);
  }

  sendError(res, 500, 'INTERNAL_SERVER_ERROR', message);
};
