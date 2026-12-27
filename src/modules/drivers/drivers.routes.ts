import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { listDriverTripsHandler } from '../trips/trips.controller.js';
import { driverTripsQuerySchema, tripIdParamsSchema } from '../trips/trips.schema.js';
import {
  getDriverAlertsHandler,
  getDriverDemandHandler,
  getDriverMeHandler,
  getDriverSettlementsHandler,
  getDriverTripSettlementHandler,
  getDriverVehiclesHandler,
} from './drivers.controller.js';
import { demandQuerySchema } from './drivers.schema.js';

const router = Router();

router.use(authenticate, requireRoles('DRIVER'));

router.get('/me', getDriverMeHandler);
router.get('/vehicles', getDriverVehiclesHandler);
router.get('/demand', validate({ query: demandQuerySchema }), getDriverDemandHandler);
router.get('/trips', validate({ query: driverTripsQuerySchema }), listDriverTripsHandler);
router.get('/settlements', getDriverSettlementsHandler);
router.get('/alerts', getDriverAlertsHandler);
router.get(
  '/trips/:id/settlement',
  validate({ params: tripIdParamsSchema }),
  getDriverTripSettlementHandler,
);

export default router;

