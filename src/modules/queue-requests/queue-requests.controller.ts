import type { Request, RequestHandler } from 'express';
import { Errors, sendSuccess } from '../../utils/response.js';
import type {
  CancelQueueRequestInput,
  CreateQueueRequestInput,
  DecideQueueRequestInput,
  QueueRequestListQuery,
} from './queue-requests.schema.js';
import {
  cancelQueueRequest,
  createQueueRequest,
  decideQueueRequest,
  listDriverQueueRequests,
  listStationQueueRequests,
} from './queue-requests.service.js';

function requireUser(req: Request) {
  if (!req.user) {
    throw Errors.unauthorized();
  }
  return req.user;
}

function requestId(req: Request): string {
  return (req.validated?.params as { id: string }).id;
}

export const createQueueRequestHandler: RequestHandler = async (req, res) => {
  const input = req.validated?.body as CreateQueueRequestInput;
  const request = await createQueueRequest(requireUser(req).id, input);
  sendSuccess(res, { request }, 201);
};

export const listQueueRequestsHandler: RequestHandler = async (req, res) => {
  const user = requireUser(req);
  const query = req.validated?.query as QueueRequestListQuery;
  const requests =
    user.role === 'DRIVER'
      ? await listDriverQueueRequests(user.id, query)
      : await listStationQueueRequests(user, query);
  sendSuccess(res, { requests }, 200);
};

export const cancelQueueRequestHandler: RequestHandler = async (req, res) => {
  const { channel } = req.validated?.body as CancelQueueRequestInput;
  const request = await cancelQueueRequest(requireUser(req).id, requestId(req), channel);
  sendSuccess(res, { request }, 200);
};

export const decideQueueRequestHandler: RequestHandler = async (req, res) => {
  const input = req.validated?.body as DecideQueueRequestInput;
  const result = await decideQueueRequest(requireUser(req), requestId(req), input);
  sendSuccess(res, result, 200);
};
