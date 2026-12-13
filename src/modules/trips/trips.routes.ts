import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  announceTripHandler,
  getTripManifestHandler,
  listDriverTripsHandler,
  reportTripDelayCancelHandler,
} from './trips.controller.js';
import {
  announceTripSchema,
  driverTripsQuerySchema,
  reportDelayCancelSchema,
  tripIdParamsSchema,
} from './trips.schema.js';

const router = Router();

router.use(authenticate, requireRoles('DRIVER'));

router.get('/', validate({ query: driverTripsQuerySchema }), listDriverTripsHandler);
router.post('/', validate({ body: announceTripSchema }), announceTripHandler);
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
