import type { NextFunction, Request, Response } from 'express';
import { AppError, sendError } from '../utils/response.js';

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  const message = err instanceof Error ? err.message : 'Internal server error';
  sendError(res, 500, 'INTERNAL_ERROR', message);
}
