import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getConfigHandler,
  getDiagnosticsHandler,
  getGatewaysHandler,
  getRuntimeTelemetryHandler,
  getSmsOutboxHandler,
  listAccountsHandler,
  provisionAccountHandler,
  simulateUssdHandler,
  toggleAccountStatusHandler,
  triggerSeatLockSweepHandler,
  unlockAccountHandler,
  updateConfigHandler,
  verifyWebhookHandler,
} from './developers.controller.js';
import {
  accountParamsSchema,
  gatewayHealthQuerySchema,
  provisionAccountSchema,
  simulateUssdSchema,
  toggleAccountStatusSchema,
  unlockAccountSchema,
  updateDeveloperConfigSchema,
  verifyWebhookSchema,
} from './developers.schema.js';

const router = Router();

router.use(authenticate, requireRoles('DEVELOPER'));

router.get('/', getDiagnosticsHandler);
router.get('/diagnostics', getDiagnosticsHandler);
router.get('/runtime', getRuntimeTelemetryHandler);
router.get('/gateways', validate({ query: gatewayHealthQuerySchema }), getGatewaysHandler);
router.post('/gateways/verify-webhook', validate({ body: verifyWebhookSchema }), verifyWebhookHandler);
router.get('/sms-outbox', getSmsOutboxHandler);
router.post('/ussd/simulate', validate({ body: simulateUssdSchema }), simulateUssdHandler);
router.post('/jobs/seat-lock-sweep', triggerSeatLockSweepHandler);
router.get('/config', getConfigHandler);
router.patch('/config', validate({ body: updateDeveloperConfigSchema }), updateConfigHandler);
router.get('/accounts', listAccountsHandler);
router.post('/accounts', validate({ body: provisionAccountSchema }), provisionAccountHandler);
router.patch(
  '/accounts/:id/status',
  validate({ params: accountParamsSchema, body: toggleAccountStatusSchema }),
  toggleAccountStatusHandler,
);
router.post(
  '/accounts/:id/unlock',
  validate({ params: accountParamsSchema, body: unlockAccountSchema }),
  unlockAccountHandler,
);

export default router;
