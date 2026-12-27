import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireStationScope } from '../../middlewares/stationScope.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { getStationReportHandler } from './reports.controller.js';
import { stationReportQuerySchema } from './reports.schema.js';

export const reportsRouter = Router();

reportsRouter.use(requireAuth, requireStationScope);

reportsRouter.get(
  '/station',
  requireRoles('STATION_MANAGER'),
  validate({ query: stationReportQuerySchema }),
  getStationReportHandler
);

