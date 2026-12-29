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
  openDriverLiveHandler,
} from './drivers.controller.js';
import { demandQuerySchema } from './drivers.schema.js';
import {
  getDriverByNidHandler,
  listDriversHandler,
  registerDriverHandler,
} from './drivers.station.controller.js';
import { registerDriverSchema } from './drivers.station.schema.js';

const router = Router();

router.use(authenticate);

// Station Operator / Manager / Governance routes
router.get(
  '/',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER', 'REGIONAL_MANAGER', 'FEDERAL_MANAGER'),
  listDriversHandler,
);
router.get(
  '/nid/:nid',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  getDriverByNidHandler,
);
router.post(
  '/',
  requireRoles('STATION_OPERATOR'),
  validate({ body: registerDriverSchema }),
  registerDriverHandler,
);

// Driver self-service routes (PostgreSQL)
router.use(requireRoles('DRIVER'));

router.get('/me', getDriverMeHandler);
router.get('/vehicles', getDriverVehiclesHandler);
router.get('/demand', validate({ query: demandQuerySchema }), getDriverDemandHandler);
router.get('/trips', validate({ query: driverTripsQuerySchema }), listDriverTripsHandler);
router.get('/settlements', getDriverSettlementsHandler);
router.get('/alerts', getDriverAlertsHandler);
router.get('/live', openDriverLiveHandler);
router.get(
  '/trips/:id/settlement',
  validate({ params: tripIdParamsSchema }),
  getDriverTripSettlementHandler,
);

export default router;
