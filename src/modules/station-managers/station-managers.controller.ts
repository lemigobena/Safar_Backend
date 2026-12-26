import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type {
  CreateOperatorInput,
  OperatorListQuery,
  UpdateOperatorInput,
} from './station-managers.schema.js';
import {
  createStationOperator,
  getStationManagerOverview,
  listStationAuditLogs,
  listStationOperators,
  updateStationOperator,
} from './station-managers.service.js';

export function getOverviewHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = getStationManagerOverview(stationId);
  sendSuccess(res, data);
}

export function listOperatorsHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = listStationOperators(stationId, req.query as OperatorListQuery);
  sendSuccess(res, data);
}

export async function createOperatorHandler(req: Request, res: Response): Promise<void> {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.sub;
  const data = await createStationOperator(req.body as CreateOperatorInput, stationId, actorId);
  sendSuccess(res, data, 201, 'Operator created successfully');
}

export function updateOperatorHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.sub;
  const operatorId = req.params['id'] as string;
  const data = updateStationOperator(operatorId, req.body as UpdateOperatorInput, stationId, actorId);
  sendSuccess(res, data, 200, 'Operator updated successfully');
}

export function listAuditLogsHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = listStationAuditLogs(stationId);
  sendSuccess(res, data);
}

