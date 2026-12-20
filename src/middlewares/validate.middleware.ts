import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { Errors } from '../utils/response.js';

export interface RequestValidationSchemas {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

export interface ValidatedRequestData {
  body?: unknown;
  params?: unknown;
  query?: unknown;
}

declare global {
  namespace Express {
    interface Request {
      validated?: ValidatedRequestData;
      rawBody?: Buffer;
    }
  }
}

export function validate(schemas: RequestValidationSchemas): RequestHandler {
  return (req, _res, next) => {
    const validated: ValidatedRequestData = {};
    const issues: Array<{
      location: 'body' | 'params' | 'query';
      path: string;
      message: string;
    }> = [];

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body ?? {});
      if (!result.success) {
        for (const issue of result.error.issues) {
          issues.push({
            location: 'body',
            path: issue.path.join('.'),
            message: issue.message,
          });
        }
      } else {
        validated.body = result.data;
        req.body = result.data;
      }
    }

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (!result.success) {
        for (const issue of result.error.issues) {
          issues.push({
            location: 'params',
            path: issue.path.join('.'),
            message: issue.message,
          });
        }
      } else {
        validated.params = result.data;
        Object.assign(req.params, result.data as Record<string, unknown>);
      }
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      if (!result.success) {
        for (const issue of result.error.issues) {
          issues.push({
            location: 'query',
            path: issue.path.join('.'),
            message: issue.message,
          });
        }
      } else {
        validated.query = result.data;
      }
    }

    if (issues.length > 0) {
      next(Errors.badRequest('VALIDATION_ERROR', 'Request validation failed', issues));
      return;
    }

    req.validated = validated;
    next();
  };
}
