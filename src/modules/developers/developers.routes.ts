import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getConfigHandler,
  getDiagnosticsHandler,
  getGatewaysHandler,
  listAccountsHandler,
  provisionAccountHandler,
  toggleAccountStatusHandler,
  updateConfigHandler,
} from './developers.controller.js';
import {
  accountParamsSchema,
  gatewayHealthQuerySchema,
  provisionAccountSchema,
  toggleAccountStatusSchema,
  updateDeveloperConfigSchema,
} from './developers.schema.js';

const router = Router();

router.use(authenticate, requireRoles('DEVELOPER'));

router.get('/', getDiagnosticsHandler);
router.get('/diagnostics', getDiagnosticsHandler);
router.get('/gateways', validate({ query: gatewayHealthQuerySchema }), getGatewaysHandler);
router.get('/config', getConfigHandler);
router.patch('/config', validate({ body: updateDeveloperConfigSchema }), updateConfigHandler);
router.get('/accounts', listAccountsHandler);
router.post('/accounts', validate({ body: provisionAccountSchema }), provisionAccountHandler);
router.patch(
  '/accounts/:id/status',
  validate({ params: accountParamsSchema, body: toggleAccountStatusSchema }),
  toggleAccountStatusHandler,
);

export default router;
