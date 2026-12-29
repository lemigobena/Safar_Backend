import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  createTripRequestHandler,
  getProfileHandler,
  getTicketsHandler,
  listDemandHandler,
  listNotificationsHandler,
  listRoutesHandler,
  listTripRequestsHandler,
  registerHandler,
  searchTripsHandler,
  updateProfileHandler,
  verifyTicketQrHandler,
} from './passengers.controller.js';
import {
  createTripRequestSchema,
  passengerDemandQuerySchema,
  passengerTicketsQuerySchema,
  passengerTripsQuerySchema,
  registerPassengerSchema,
  updatePassengerProfileSchema,
  verifyTicketQrSchema,
} from './passengers.schema.js';

const router = Router();

router.post('/register', validate({ body: registerPassengerSchema }), registerHandler);
router.get('/routes', listRoutesHandler);
router.get('/demand', validate({ query: passengerDemandQuerySchema }), listDemandHandler);
router.get('/trips', validate({ query: passengerTripsQuerySchema }), searchTripsHandler);

router.post(
  '/trip-requests',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ body: createTripRequestSchema }),
  createTripRequestHandler,
);
router.get(
  '/trip-requests',
  authenticate,
  requireRoles('PASSENGER'),
  listTripRequestsHandler,
);
router.get(
  '/notifications',
  authenticate,
  requireRoles('PASSENGER'),
  listNotificationsHandler,
);

router.get('/profile', authenticate, requireRoles('PASSENGER'), getProfileHandler);
router.patch(
  '/profile',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ body: updatePassengerProfileSchema }),
  updateProfileHandler,
);

router.get(
  '/tickets',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ query: passengerTicketsQuerySchema }),
  getTicketsHandler,
);

router.post(
  '/tickets/verify',
  validate({ body: verifyTicketQrSchema }),
  verifyTicketQrHandler,
);

export default router;
