import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireStationScope } from '../../middlewares/stationScope.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { listMyVehiclesHandler } from './vehicles.controller.js';
import {
  listVehiclesHandler,
  updateVehicleCapabilityHandler,
} from './vehicles.station.controller.js';
import {
  updateVehicleCapabilitySchema,
  vehicleIdParamsSchema,
  vehicleListQuerySchema,
} from './vehicles.station.schema.js';

const router = Router();

router.use(authenticate);

// Dispatch GET / by role: Driver gets PostgreSQL vehicles; Station roles get station-scoped vehicles.
router.get('/', (req, res, next) => {
  if (req.user?.role === 'DRIVER') {
    void listMyVehiclesHandler(req, res, next);
    return;
  }
  requireRoles('STATION_MANAGER', 'STATION_OPERATOR')(req, res, (err) => {
    if (err) {
      next(err);
      return;
    }
    requireStationScope(req, res, (scopeErr) => {
      if (scopeErr) {
        next(scopeErr);
        return;
      }
      validate({ query: vehicleListQuerySchema })(req, res, (valErr) => {
        if (valErr) {
          next(valErr);
          return;
        }
        Promise.resolve(listVehiclesHandler(req, res, next)).catch(next);
      });
    });
  });
});

router.patch(
  '/:id/capability',
  requireRoles('STATION_MANAGER'),
  requireStationScope,
  validate({ params: vehicleIdParamsSchema, body: updateVehicleCapabilitySchema }),
  updateVehicleCapabilityHandler,
);

export default router;
