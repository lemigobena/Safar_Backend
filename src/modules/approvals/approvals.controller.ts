import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { CreateApprovalInput } from './approvals.schema.js';
import { decideApproval, getApprovalByTripId } from './approvals.service.js';

export function createApprovalHandler(req: Request, res: Response): void {
  const operatorId = req.user?.sub ?? 'op-mercato-01';
  const approval = decideApproval(req.body as CreateApprovalInput, operatorId);
  sendSuccess(res, approval, 201, `Departure ${approval.decision.toLowerCase()}`);
}

export function getApprovalHandler(req: Request, res: Response): void {
  const approval = getApprovalByTripId(String(req.params['tripId'] ?? ''));
  sendSuccess(res, approval);
}
