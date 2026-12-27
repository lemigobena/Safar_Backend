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

const router = Router();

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

export default router;
