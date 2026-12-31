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
import {
  getTripHandler as getStationTripHandler,
  listTripsHandler as listStationTripsHandler,
} from './trips.station.controller.js';
import { listTripsQuerySchema } from './trips.station.schema.js';

const router = Router();

// Public/passenger seat map (PostgreSQL) — mounted before role guards
router.get(
  '/:id/seats',
  optionalAuth,
  validate({ params: tripIdParamsSchema }),
  getTripSeatsHandler,
);

router.use(authenticate);

// Dispatch GET / by role: Driver gets PostgreSQL driver trips; station staff, Regional Managers and Developers get station trips. Federal Managers only see region totals.
router.get('/', (req, res, next) => {
  if (req.user?.role === 'DRIVER') {
    validate({ query: driverTripsQuerySchema })(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      void listDriverTripsHandler(req, res, next);
    });
    return;
  }
  requireRoles(
    'STATION_OPERATOR',
    'STATION_MANAGER',
    'REGIONAL_MANAGER',
    'DEVELOPER',
  )(req, res, (err) => {
    if (err) {
      next(err);
      return;
    }
    validate({ query: listTripsQuerySchema })(req, res, (valErr) => {
      if (valErr) {
        next(valErr);
        return;
      }
      Promise.resolve(listStationTripsHandler(req, res, next)).catch(next);
    });
  });
});

// Driver-only PostgreSQL trip endpoints
router.post(
  '/',
  requireRoles('DRIVER'),
  validate({ body: announceTripSchema }),
  announceTripHandler,
);
router.post(
  '/round-trip',
  requireRoles('DRIVER'),
  validate({ body: announceRoundTripSchema }),
  announceRoundTripHandler,
);
router.get(
  '/:id/manifest',
  requireRoles('DRIVER'),
  validate({ params: tripIdParamsSchema }),
  getTripManifestHandler,
);
router.patch(
  '/:id/status',
  requireRoles('DRIVER'),
  validate({ params: tripIdParamsSchema, body: reportDelayCancelSchema }),
  reportTripDelayCancelHandler,
);

// Station / Governance trip detail (mounted after /:id/seats and /:id/manifest)
router.get(
  '/:id',
  requireRoles(
    'STATION_OPERATOR',
    'STATION_MANAGER',
    'REGIONAL_MANAGER',
    'DEVELOPER',
  ),
  getStationTripHandler,
);

export default router;
