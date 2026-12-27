import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  createSettlementHandler,
  dashboardHandler,
  listSettlementsHandler,
} from './station-operators.controller.js';
import { createSettlementSchema } from './station-operators.schema.js';

export const stationOperatorsRouter = Router();

stationOperatorsRouter.use(requireAuth);
stationOperatorsRouter.use(requireRoles('STATION_OPERATOR', 'STATION_MANAGER'));

stationOperatorsRouter.get('/dashboard', dashboardHandler);
stationOperatorsRouter.get('/settlements', listSettlementsHandler);
stationOperatorsRouter.post(
  '/settlements',
  requireRoles('STATION_OPERATOR'),
  validate({ body: createSettlementSchema }),
  createSettlementHandler
);
