import type { Response } from 'express';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const Errors = {
  badRequest: (code: string, message: string, details?: unknown) =>
    new AppError(400, code, message, details),
  unauthorized: (code = 'UNAUTHORIZED', message = 'Authentication required') =>
    new AppError(401, code, message),
  forbidden: (code = 'FORBIDDEN', message = 'Access denied', details?: unknown) =>
    new AppError(403, code, message, details),
  notFound: (code = 'NOT_FOUND', message = 'Resource not found') =>
    new AppError(404, code, message),
  conflict: (code = 'CONFLICT', message = 'Conflict', details?: unknown) =>
    new AppError(409, code, message, details),
  gone: (code = 'GONE', message = 'Resource gone', details?: unknown) =>
    new AppError(410, code, message, details),
};

export function sanitizeJson<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    ),
  ) as T;
}

export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200,
  metaOrMessage?: Record<string, unknown> | string,
): Response {
  const payload: {
    success: true;
    data: T;
    message?: string;
    meta?: Record<string, unknown>;
  } = {
    success: true,
    data: sanitizeJson(data),
  };

  if (typeof metaOrMessage === 'string') {
    payload.message = metaOrMessage;
  } else if (metaOrMessage !== undefined) {
    payload.meta = sanitizeJson(metaOrMessage);
  }

  return res.status(statusCode).json(payload);
}

export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): Response {
  const errorBody: {
    code: string;
    message: string;
    details?: unknown;
  } = {
    code,
    message,
  };

  if (details !== undefined) {
    errorBody.details = sanitizeJson(details);
  }

  return res.status(statusCode).json({
    success: false,
    error: errorBody,
  });
}

export function normalizeEthiopianPhone(input: string): string {
  const cleaned = input.replace(/[\s()-]/g, '');
  if (/^\+251[79]\d{8}$/.test(cleaned)) return cleaned;
  if (/^251[79]\d{8}$/.test(cleaned)) return `+${cleaned}`;
  if (/^0[79]\d{8}$/.test(cleaned)) return `+251${cleaned.slice(1)}`;
  return cleaned;
}

export function decimalToNumber(value: string | number | { toString(): string }): number {
  const num = Number(typeof value === 'object' ? value.toString() : value);
  return Number.isFinite(num) ? num : 0;
}
