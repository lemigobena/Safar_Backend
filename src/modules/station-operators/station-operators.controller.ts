import type { RequestHandler } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { CreateSettlementInput } from './station-operators.schema.js';
import { createDailySettlement, getOperatorDashboard, listSettlements } from './station-operators.service.js';

export const dashboardHandler: RequestHandler = async (req, res) => {
  sendSuccess(res, await getOperatorDashboard(req.user!.stationId));
};

export const listSettlementsHandler: RequestHandler = async (req, res) => {
  const items = await listSettlements(req.user!.stationId);
  sendSuccess(res, { items, total: items.length });
};

export const createSettlementHandler: RequestHandler = async (req, res) => {
  const settlement = await createDailySettlement(req.body as CreateSettlementInput, req.user!);
  sendSuccess(res, settlement, 201, 'Trip settlement reconciled and logged');
};
