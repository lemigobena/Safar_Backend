import { Router } from 'express';
import { optionalAuth } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { getTripSeatsHandler } from './trips.controller.js';
import { tripIdParamsSchema } from './trips.schema.js';

const router = Router();

router.get(
  '/:id/seats',
  optionalAuth,
  validate({ params: tripIdParamsSchema }),
  getTripSeatsHandler,
);

export default router;
