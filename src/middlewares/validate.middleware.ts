import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { sendError } from '../utils/response.js';

interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export function validate(schemas: ValidationSchemas) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (schemas.params) {
      const parsed = schemas.params.safeParse(req.params);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid route parameters', parsed.error.flatten());
        return;
      }
      req.params = parsed.data as Request['params'];
    }

    if (schemas.query) {
      const parsed = schemas.query.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid query parameters', parsed.error.flatten());
        return;
      }
      Object.defineProperty(req, 'query', {
        value: parsed.data,
        writable: true,
        configurable: true,
      });
    }

    if (schemas.body) {
      const parsed = schemas.body.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid request body', parsed.error.flatten());
        return;
      }
      req.body = parsed.data;
    }

    next();
  };
}
