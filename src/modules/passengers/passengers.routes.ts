import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getProfileHandler,
  registerHandler,
  searchTripsHandler,
  updateProfileHandler,
} from './passengers.controller.js';
import {
  passengerTripsQuerySchema,
  registerPassengerSchema,
  updatePassengerProfileSchema,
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

export default router;
