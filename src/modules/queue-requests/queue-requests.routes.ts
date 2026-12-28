import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  cancelQueueRequestHandler,
  createQueueRequestHandler,
  decideQueueRequestHandler,
  listQueueRequestsHandler,
} from './queue-requests.controller.js';
import {
  cancelQueueRequestSchema,
  createQueueRequestSchema,
  decideQueueRequestSchema,
  queueRequestIdParamsSchema,
  queueRequestListQuerySchema,
} from './queue-requests.schema.js';

const router = Router();

router.use(authenticate);

// A driver sees their own requests, an operator those of their station.
router.get(
  '/',
  requireRoles('DRIVER', 'STATION_OPERATOR'),
  validate({ query: queueRequestListQuerySchema }),
  listQueueRequestsHandler,
);
router.post(
  '/',
  requireRoles('DRIVER'),
  validate({ body: createQueueRequestSchema }),
  createQueueRequestHandler,
);
router.post(
  '/:id/cancel',
  requireRoles('DRIVER'),
  validate({ params: queueRequestIdParamsSchema, body: cancelQueueRequestSchema }),
  cancelQueueRequestHandler,
);
router.post(
  '/:id/decision',
  requireRoles('STATION_OPERATOR'),
  validate({ params: queueRequestIdParamsSchema, body: decideQueueRequestSchema }),
  decideQueueRequestHandler,
);

export default router;
