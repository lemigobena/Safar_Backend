import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  assignManagerHandler,
  getAuditLogsHandler,
  getFlagsHandler,
  getReportsHandler,
  getRoutesHandler,
  getStationsHandler,
  removeManagerHandler,
} from './regional-managers.controller.js';
import {
  assignStationManagerSchema,
  flagsQuerySchema,
  removeStationManagerSchema,
  reportsQuerySchema,
  stationIdParamsSchema,
} from './regional-managers.schema.js';

export const regionalManagersRouter = Router();

regionalManagersRouter.use(authenticate, requireRoles('REGIONAL_MANAGER'));

regionalManagersRouter.get('/stations', getStationsHandler);
regionalManagersRouter.post(
  '/stations/:stationId/manager',
  validate({ params: stationIdParamsSchema, body: assignStationManagerSchema }),
  assignManagerHandler,
);
regionalManagersRouter.delete(
  '/stations/:stationId/manager',
  validate({ params: stationIdParamsSchema, body: removeStationManagerSchema }),
  removeManagerHandler,
);
regionalManagersRouter.get('/routes', getRoutesHandler);
regionalManagersRouter.get(
  '/flags',
  validate({ query: flagsQuerySchema }),
  getFlagsHandler,
);
regionalManagersRouter.get(
  '/reports',
  validate({ query: reportsQuerySchema }),
  getReportsHandler,
);
regionalManagersRouter.get('/audit-logs', getAuditLogsHandler);

