import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { createApprovalHandler, getApprovalHandler } from './approvals.controller.js';
import { createApprovalSchema } from './approvals.schema.js';

export const approvalsRouter = Router();

approvalsRouter.use(requireAuth);

approvalsRouter.post(
  '/',
  requireRoles('STATION_OPERATOR'),
  validate({ body: createApprovalSchema }),
  createApprovalHandler
);
approvalsRouter.get(
  '/:tripId',
  requireRoles('STATION_OPERATOR', 'STATION_MANAGER'),
  getApprovalHandler
);
