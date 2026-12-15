import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { LoginInput } from './auth.schema.js';
import { loginStationOperator } from './auth.service.js';

export async function loginHandler(req: Request, res: Response): Promise<void> {
  const result = await loginStationOperator(req.body as LoginInput);
  sendSuccess(res, result, 200, 'Signed in successfully');
}

export function meHandler(req: Request, res: Response): void {
  sendSuccess(res, { user: req.user }, 200);
}
