import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getDriverByNidHandler,
  listDriversHandler,
  registerDriverHandler,
} from './drivers.controller.js';
import { registerDriverSchema } from './drivers.schema.js';

export const driversRouter = Router();

driversRouter.use(requireAuth);

driversRouter.get(
  '/',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER', 'REGIONAL_MANAGER', 'FEDERAL_MANAGER'),
  listDriversHandler
);
driversRouter.get(
  '/nid/:nid',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  getDriverByNidHandler
);
driversRouter.post(
  '/',
  requireRoles('STATION_OPERATOR'),
  validate({ body: registerDriverSchema }),
  registerDriverHandler
);
