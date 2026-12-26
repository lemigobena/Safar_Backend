import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireStationScope } from '../../middlewares/stationScope.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  listVehiclesHandler,
  updateVehicleCapabilityHandler,
} from './vehicles.controller.js';
import {
  updateVehicleCapabilitySchema,
  vehicleIdParamsSchema,
  vehicleListQuerySchema,
} from './vehicles.schema.js';

export const vehiclesRouter = Router();

vehiclesRouter.use(requireAuth, requireStationScope);

vehiclesRouter.get(
  '/',
  requireRoles('STATION_MANAGER', 'STATION_OPERATOR'),
  validate({ query: vehicleListQuerySchema }),
  listVehiclesHandler
);

vehiclesRouter.patch(
  '/:id/capability',
  requireRoles('STATION_MANAGER'),
  validate({ params: vehicleIdParamsSchema, body: updateVehicleCapabilitySchema }),
  updateVehicleCapabilityHandler
);

