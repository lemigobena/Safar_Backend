import { Router } from 'express';
import { authenticate, optionalAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  announceRoundTripHandler,
  announceTripHandler,
  getTripManifestHandler,
  getTripSeatsHandler,
  listDriverTripsHandler,
  reportTripDelayCancelHandler,
} from './trips.controller.js';
import {
  announceRoundTripSchema,
  announceTripSchema,
  driverTripsQuerySchema,
  reportDelayCancelSchema,
  tripIdParamsSchema,
} from './trips.schema.js';

const router = Router();

// Public/passenger seat map (mounted before Driver-only guard)
router.get(
  '/:id/seats',
  optionalAuth,
  validate({ params: tripIdParamsSchema }),
  getTripSeatsHandler,
);

router.use(authenticate, requireRoles('DRIVER'));

router.get('/', validate({ query: driverTripsQuerySchema }), listDriverTripsHandler);
router.post('/', validate({ body: announceTripSchema }), announceTripHandler);
router.post(
  '/round-trip',
  validate({ body: announceRoundTripSchema }),
  announceRoundTripHandler,
);
router.get(
  '/:id/manifest',
  validate({ params: tripIdParamsSchema }),
  getTripManifestHandler,
);
router.patch(
  '/:id/status',
  validate({ params: tripIdParamsSchema, body: reportDelayCancelSchema }),
  reportTripDelayCancelHandler,
);

export default router;
