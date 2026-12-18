import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  checkoutHandler,
  holdSeatsHandler,
  listTripReservationsHandler,
} from './reservations.controller.js';
import { checkoutReservationsSchema, holdSeatsSchema } from './reservations.schema.js';

export const reservationsRouter = Router();

reservationsRouter.use(requireAuth);

reservationsRouter.get(
  '/trip/:tripId',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  listTripReservationsHandler
);
reservationsRouter.post(
  '/',
  requireRoles('STATION_OPERATOR', 'PASSENGER'),
  validate({ body: holdSeatsSchema }),
  holdSeatsHandler
);
reservationsRouter.post(
  '/checkout',
  requireRoles('STATION_OPERATOR'),
  validate({ body: checkoutReservationsSchema }),
  checkoutHandler
);
