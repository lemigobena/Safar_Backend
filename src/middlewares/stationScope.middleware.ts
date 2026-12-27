import type { NextFunction, Request, Response } from 'express';
import { AppError, sendError } from '../utils/response.js';

export function requireStationScope(req: Request, res: Response, next: NextFunction): void {
  const actorStationId = req.user?.stationId;
  if (!actorStationId) {
    sendError(res, 403, 'STATION_SCOPE_REQUIRED', 'Authenticated user is not assigned to a station');
    return;
  }

  const requestedStationId =
    (typeof req.params['stationId'] === 'string' && req.params['stationId']) ||
    (typeof req.query['stationId'] === 'string' && req.query['stationId']) ||
    undefined;

  if (requestedStationId && requestedStationId !== actorStationId) {
    sendError(
      res,
      403,
      'STATION_SCOPE_VIOLATION',
      `Access denied for station ${requestedStationId}`
    );
    return;
  }

  next();
}

export function assertSameStation(
  actorStationId: string | undefined,
  resourceStationId: string,
  resourceLabel: string
): void {
  if (!actorStationId || actorStationId !== resourceStationId) {
    throw new AppError(
      403,
      'STATION_SCOPE_VIOLATION',
      `You are not authorized to access or modify this ${resourceLabel}`
    );
  }
}

