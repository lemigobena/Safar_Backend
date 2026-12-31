import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  activateRegionalManagerHandler,
  federalOverviewHandler,
  federalReportHandler,
  listRegionalManagersHandler,
  registerRegionalManagerHandler,
  suspendRegionalManagerHandler,
} from './federal-managers.controller.js';
import {
  federalReportQuerySchema,
  regionalManagerParamsSchema,
  registerRegionalManagerSchema,
  suspendRegionalManagerSchema,
} from './federal-managers.schema.js';

export const federalManagersRouter = Router();

federalManagersRouter.use(authenticate, requireRoles('FEDERAL_MANAGER'));

federalManagersRouter.get('/overview', federalOverviewHandler);
federalManagersRouter.get('/reports', validate({ query: federalReportQuerySchema }), federalReportHandler);

federalManagersRouter.get('/regional-managers', listRegionalManagersHandler);
federalManagersRouter.post(
  '/regional-managers',
  validate({ body: registerRegionalManagerSchema }),
  registerRegionalManagerHandler,
);
federalManagersRouter.post(
  '/regional-managers/:managerId/suspend',
  validate({ params: regionalManagerParamsSchema, body: suspendRegionalManagerSchema }),
  suspendRegionalManagerHandler,
);
federalManagersRouter.post(
  '/regional-managers/:managerId/activate',
  validate({ params: regionalManagerParamsSchema }),
  activateRegionalManagerHandler,
);
