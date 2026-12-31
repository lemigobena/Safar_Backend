import type { Request, RequestHandler, Response } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import { notifyFifoDemandForApprovedTrip } from '../notifications/demandNotifications.service.js';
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

export const createApprovalHandler: RequestHandler = async (req, res) => {
  const approval = await decideApproval(req.body as CreateApprovalInput, req.user!);
  sendSuccess(res, approval, 201, `Departure ${approval.decision.toLowerCase()}`);
};

export const getApprovalHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await getApprovalByTripId(String(req.params['tripId'] ?? ''), req.user!.stationId));
};

export async function notifyDemandHandler(req: Request, res: Response): Promise<void> {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  const tripId = String(req.params['tripId'] ?? '');
  const result = await notifyFifoDemandForApprovedTrip(tripId, {
    id: req.user.id,
    role: req.user.role,
  });
  sendSuccess(res, result, 200);
}

export const listFlaggedHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await listFlaggedDepartures(req.user!.stationId!, req.validated!.query as FlaggedListQuery));
};

export const correctFlagHandler: RequestHandler = async (req, res) => {
  const data = await correctFlaggedDeparture(String(req.params['id']), req.body as CorrectFlagInput, req.user!);
  sendSuccess(res, data, 201, `Flagged departure ${data.outcome}`);
};
