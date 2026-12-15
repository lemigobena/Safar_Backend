import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getProfileHandler,
  getTicketsHandler,
  registerHandler,
  searchTripsHandler,
  updateProfileHandler,
  verifyTicketQrHandler,
} from './passengers.controller.js';
import {
  passengerTicketsQuerySchema,
  passengerTripsQuerySchema,
  registerPassengerSchema,
  updatePassengerProfileSchema,
  verifyTicketQrSchema,
} from './passengers.schema.js';

const router = Router();

router.post('/register', validate({ body: registerPassengerSchema }), registerHandler);
router.get('/trips', validate({ query: passengerTripsQuerySchema }), searchTripsHandler);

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
