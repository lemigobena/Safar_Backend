import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireUssdGatewaySecret } from '../../middlewares/ussdGateway.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  passengerUssdSimulatorHandler,
  ussdHandler,
  ussdSimulatorHandler,
} from './ussd.controller.js';
import { ussdSessionSchema, ussdSimulatorSchema } from './ussd.schema.js';

const router = Router();

router.post(
  '/',
  requireUssdGatewaySecret,
  validate({ body: ussdSessionSchema }),
  ussdHandler,
);
router.post(
  '/session',
  requireUssdGatewaySecret,
  validate({ body: ussdSessionSchema }),
  ussdHandler,
);
router.post(
  '/842',
  requireUssdGatewaySecret,
  validate({ body: ussdSessionSchema }),
  ussdHandler,
);
router.post(
  '/simulator',
  authenticate,
  requireRoles('DRIVER'),
  validate({ body: ussdSimulatorSchema }),
  ussdSimulatorHandler,
);
router.post(
  '/passenger/simulator',
  authenticate,
  requireRoles('PASSENGER'),
  validate({ body: ussdSimulatorSchema }),
  passengerUssdSimulatorHandler,
);

export default router;
