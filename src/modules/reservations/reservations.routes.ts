import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  holdSeatHandler,
  releaseSeatByIdHandler,
  releaseSeatHandler,
} from './reservations.controller.js';
import {
  holdReservationSchema,
  releaseReservationParamsSchema,
} from './reservations.schema.js';
import {
  checkoutHandler,
  holdSeatsHandler,
  listTripReservationsHandler,
} from './reservations.station.controller.js';
import {
  checkoutReservationsSchema,
  holdSeatsSchema,
} from './reservations.station.schema.js';

const router = Router();

// Passenger PostgreSQL endpoints
router.post(
  '/hold',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ body: holdReservationSchema }),
  holdSeatHandler,
);

router.delete(
  '/release',
  authenticate,
  requireRoles('PASSENGER'),
  releaseSeatHandler,
);

router.delete(
  '/release/:id',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ params: releaseReservationParamsSchema }),
  releaseSeatByIdHandler,
);

// Station Operator / Manager walk-in endpoints
router.get(
  '/trip/:tripId',
  authenticate,
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  listTripReservationsHandler,
);
router.post(
  '/',
  authenticate,
  requireRoles('STATION_OPERATOR', 'PASSENGER'),
  validate({ body: holdSeatsSchema }),
  holdSeatsHandler,
);
router.post(
  '/checkout',
  authenticate,
  requireRoles('STATION_OPERATOR'),
  validate({ body: checkoutReservationsSchema }),
  checkoutHandler,
);

export default router;
