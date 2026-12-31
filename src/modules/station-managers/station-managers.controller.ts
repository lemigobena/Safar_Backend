import type { RequestHandler } from 'express';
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

export const getOverviewHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const data = await getStationManagerOverview(stationId);
  sendSuccess(res, data);
};

export const listOperatorsHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const data = await listStationOperators(stationId, req.validated!.query as OperatorListQuery);
  sendSuccess(res, data);
};

export const createOperatorHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const data = await createStationOperator(req.body as CreateOperatorInput, stationId, actorId);
  sendSuccess(res, data, 201, 'Operator created successfully');
};

export const updateOperatorHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const operatorId = req.params['id'] as string;
  const data = await updateStationOperator(operatorId, req.body as UpdateOperatorInput, stationId, actorId);
  sendSuccess(res, data, 200, 'Operator updated successfully');
};

export const resetOperatorPasswordHandler: RequestHandler = async (req, res) => {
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
};

export const removeOperatorHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const operatorId = req.params['id'] as string;
  const data = await removeStationOperator(operatorId, stationId, actorId);
  sendSuccess(res, data, 200, 'Operator removed successfully');
};

export const listAuditLogsHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const data = await listStationAuditLogs(stationId);
  sendSuccess(res, data);
};

export const listTariffsHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const data = await listStationTariffs(stationId);
  sendSuccess(res, data);
};

export const createTariffHandler: RequestHandler = async (req, res) => {
  const data = await createStationTariff(req.body as CreateTariffInput, req.user!);
  sendSuccess(res, data, 201, 'Tariff created successfully');
};

export const updateTariffHandler: RequestHandler = async (req, res) => {
  const data = await updateStationTariff(String(req.params['id']), req.body as UpdateTariffInput, req.user!);
  sendSuccess(res, data, 200, 'Tariff updated successfully');
};

export const changeManagerPasswordHandler: RequestHandler = async (req, res) => {
  const stationId = req.user!.stationId!;
  const actorId = req.user!.id;
  const data = await changeStationManagerPassword(
    req.body as ChangeManagerPasswordInput,
    stationId,
    actorId,
  );
  sendSuccess(res, data, 200, 'Password changed successfully');
};

