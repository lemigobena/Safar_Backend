import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type {
  CorrectFlagInput,
  CreateApprovalInput,
  FlaggedListQuery,
} from './approvals.schema.js';
import {
  correctFlaggedDeparture,
  decideApproval,
  getApprovalByTripId,
  listFlaggedDepartures,
} from './approvals.service.js';

export function createApprovalHandler(req: Request, res: Response): void {
  const operatorId = req.user?.sub ?? 'op-mercato-01';
  const approval = decideApproval(req.body as CreateApprovalInput, operatorId);
  sendSuccess(res, approval, 201, `Departure ${approval.decision.toLowerCase()}`);
}

export function getApprovalHandler(req: Request, res: Response): void {
  const approval = getApprovalByTripId(String(req.params['tripId'] ?? ''));
  sendSuccess(res, approval);
}

export function listFlaggedHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = listFlaggedDepartures(stationId, req.query as FlaggedListQuery);
  sendSuccess(res, data);
}

export function correctFlagHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.sub;
  const actorName = req.user!.name;
  const tripId = req.params['id'] as string;
  const data = correctFlaggedDeparture(
    tripId,
    req.body as CorrectFlagInput,
    stationId,
    actorId,
    actorName
  );
  sendSuccess(res, data, 201, `Flagged departure ${data.outcome}`);
}
