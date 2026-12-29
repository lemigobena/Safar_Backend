import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type {
  ChangeManagerPasswordInput,
  CreateOperatorInput,
  CreateTariffInput,
  OperatorListQuery,
  ResetOperatorPasswordInput,
  UpdateOperatorInput,
  UpdateTariffInput,
} from './station-managers.schema.js';
import {
  changeStationManagerPassword,
  createStationOperator,
  createStationTariff,
  getStationManagerOverview,
  listStationAuditLogs,
  listStationOperators,
  listStationTariffs,
  removeStationOperator,
  resetStationOperatorPassword,
  updateStationOperator,
  updateStationTariff,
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
  const actorId = req.user!.id;
  const data = await createStationOperator(req.body as CreateOperatorInput, stationId, actorId);
  sendSuccess(res, data, 201, 'Operator created successfully');
}

export function updateOperatorHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const operatorId = req.params['id'] as string;
  const data = updateStationOperator(operatorId, req.body as UpdateOperatorInput, stationId, actorId);
  sendSuccess(res, data, 200, 'Operator updated successfully');
}

export async function resetOperatorPasswordHandler(req: Request, res: Response): Promise<void> {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const operatorId = req.params['id'] as string;
  const data = await resetStationOperatorPassword(
    operatorId,
    req.body as ResetOperatorPasswordInput,
    stationId,
    actorId
  );
  sendSuccess(res, data, 200, 'Operator password reset successfully');
}

export function removeOperatorHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const operatorId = req.params['id'] as string;
  const data = removeStationOperator(operatorId, stationId, actorId);
  sendSuccess(res, data, 200, 'Operator removed successfully');
}

export function listAuditLogsHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = listStationAuditLogs(stationId);
  sendSuccess(res, data);
}

export function listTariffsHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const data = listStationTariffs(stationId);
  sendSuccess(res, data);
}

export function createTariffHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const actorName = req.user!.name;
  const data = createStationTariff(req.body as CreateTariffInput, stationId, actorId, actorName);
  sendSuccess(res, data, 201, 'Tariff created successfully');
}

export function updateTariffHandler(req: Request, res: Response): void {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const actorName = req.user!.name;
  const tariffId = req.params['id'] as string;
  const data = updateStationTariff(
    tariffId,
    req.body as UpdateTariffInput,
    stationId,
    actorId,
    actorName,
  );
  sendSuccess(res, data, 200, 'Tariff updated successfully');
}

export async function changeManagerPasswordHandler(req: Request, res: Response): Promise<void> {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const data = await changeStationManagerPassword(
    req.body as ChangeManagerPasswordInput,
    stationId,
    actorId,
  );
  sendSuccess(res, data, 200, 'Password changed successfully');
}

