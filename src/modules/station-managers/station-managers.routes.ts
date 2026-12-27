import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireStationScope } from '../../middlewares/stationScope.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  createOperatorHandler,
  getOverviewHandler,
  listAuditLogsHandler,
  listOperatorsHandler,
  updateOperatorHandler,
} from './station-managers.controller.js';
import {
  createOperatorSchema,
  operatorIdParamsSchema,
  operatorListQuerySchema,
  updateOperatorSchema,
} from './station-managers.schema.js';

export const stationManagersRouter = Router();

stationManagersRouter.use(requireAuth, requireRoles('STATION_MANAGER'), requireStationScope);

stationManagersRouter.get('/overview', getOverviewHandler);
stationManagersRouter.get(
  '/operators',
  validate({ query: operatorListQuerySchema }),
  listOperatorsHandler
);
stationManagersRouter.post(
  '/operators',
  validate({ body: createOperatorSchema }),
  createOperatorHandler
);
stationManagersRouter.patch(
  '/operators/:id',
  validate({ params: operatorIdParamsSchema, body: updateOperatorSchema }),
  updateOperatorHandler
);
stationManagersRouter.get('/audit-logs', listAuditLogsHandler);

