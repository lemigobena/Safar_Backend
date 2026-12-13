import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { listDriverTripsHandler } from '../trips/trips.controller.js';
import { driverTripsQuerySchema } from '../trips/trips.schema.js';
import {
  getDriverDemandHandler,
  getDriverMeHandler,
  getDriverVehiclesHandler,
} from './drivers.controller.js';
import { demandQuerySchema } from './drivers.schema.js';

const router = Router();

router.use(authenticate, requireRoles('DRIVER'));

router.get('/me', getDriverMeHandler);
router.get('/vehicles', getDriverVehiclesHandler);
router.get('/demand', validate({ query: demandQuerySchema }), getDriverDemandHandler);
router.get('/trips', validate({ query: driverTripsQuerySchema }), listDriverTripsHandler);

export default router;

