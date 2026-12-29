import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireStationScope } from '../../middlewares/stationScope.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  changeManagerPasswordHandler,
  createOperatorHandler,
  createTariffHandler,
  getOverviewHandler,
  listAuditLogsHandler,
  listOperatorsHandler,
  listTariffsHandler,
  removeOperatorHandler,
  resetOperatorPasswordHandler,
  updateOperatorHandler,
  updateTariffHandler,
} from './station-managers.controller.js';
import {
  changeManagerPasswordSchema,
  createOperatorSchema,
  createTariffSchema,
  operatorIdParamsSchema,
  operatorListQuerySchema,
  resetOperatorPasswordSchema,
  tariffIdParamsSchema,
  updateOperatorSchema,
  updateTariffSchema,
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
stationManagersRouter.post(
  '/operators/:id/reset-password',
  validate({ params: operatorIdParamsSchema, body: resetOperatorPasswordSchema }),
  resetOperatorPasswordHandler
);
stationManagersRouter.delete(
  '/operators/:id',
  validate({ params: operatorIdParamsSchema }),
  removeOperatorHandler
);
stationManagersRouter.get('/audit-logs', listAuditLogsHandler);
stationManagersRouter.get('/tariffs', listTariffsHandler);
stationManagersRouter.post(
  '/tariffs',
  validate({ body: createTariffSchema }),
  createTariffHandler
);
stationManagersRouter.patch(
  '/tariffs/:id',
  validate({ params: tariffIdParamsSchema, body: updateTariffSchema }),
  updateTariffHandler
);
stationManagersRouter.post(
  '/change-password',
  validate({ body: changeManagerPasswordSchema }),
  changeManagerPasswordHandler
);

