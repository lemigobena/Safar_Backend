import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { requireStationScope } from '../../middlewares/stationScope.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  correctFlagHandler,
  createApprovalHandler,
  getApprovalHandler,
  listFlaggedHandler,
  notifyDemandHandler,
} from './approvals.controller.js';
import {
  correctFlagSchema,
  createApprovalSchema,
  flagIdParamsSchema,
  flaggedListQuerySchema,
} from './approvals.schema.js';

export const approvalsRouter = Router();

approvalsRouter.use(requireAuth);

approvalsRouter.post(
  '/',
  requireRoles('STATION_OPERATOR'),
  validate({ body: createApprovalSchema }),
  createApprovalHandler
);

// Keep static /flagged route before /:tripId
approvalsRouter.get(
  '/flagged',
  requireRoles('STATION_MANAGER'),
  requireStationScope,
  validate({ query: flaggedListQuerySchema }),
  listFlaggedHandler
);

approvalsRouter.post(
  '/:id/correct',
  requireRoles('STATION_MANAGER'),
  requireStationScope,
  validate({ params: flagIdParamsSchema, body: correctFlagSchema }),
  correctFlagHandler
);

approvalsRouter.post(
  '/:tripId/notify-demand',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  notifyDemandHandler
);

approvalsRouter.get(
  '/:tripId',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  getApprovalHandler
);
