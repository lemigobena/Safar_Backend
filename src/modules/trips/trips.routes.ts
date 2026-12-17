import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { getTripHandler, listTripsHandler } from './trips.controller.js';
import { listTripsQuerySchema } from './trips.schema.js';

export const tripsRouter = Router();

tripsRouter.use(requireAuth);
tripsRouter.use(
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER', 'REGIONAL_MANAGER', 'FEDERAL_MANAGER', 'DEVELOPER')
);

tripsRouter.get('/', validate({ query: listTripsQuerySchema }), listTripsHandler);
tripsRouter.get('/:id', getTripHandler);
