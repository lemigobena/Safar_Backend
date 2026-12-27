import type { Request, Response } from 'express';
import { sendSuccess } from '../../utils/response.js';
import type { CreateSettlementInput } from './station-operators.schema.js';
import {
  createDailySettlement,
  getOperatorDashboard,
  listSettlements,
} from './station-operators.service.js';

export function dashboardHandler(req: Request, res: Response): void {
  const data = getOperatorDashboard(req.user?.stationId);
  sendSuccess(res, data);
}

export function listSettlementsHandler(_req: Request, res: Response): void {
  const items = listSettlements();
  sendSuccess(res, { items, total: items.length });
}

export function createSettlementHandler(req: Request, res: Response): void {
  const actorId = req.user?.sub ?? 'op-mercato-01';
  const actorName = req.user?.name ?? 'Abebe Tadesse';
  const settlement = createDailySettlement(req.body as CreateSettlementInput, actorId, actorName);
  sendSuccess(res, settlement, 201, 'Trip settlement reconciled and logged');
}
