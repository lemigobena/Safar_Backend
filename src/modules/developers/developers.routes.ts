import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.middleware.js';
import { requireRoles } from '../../middlewares/rbac.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import {
  getConfigHandler,
  getDeveloperLogsHandler,
  getDiagnosticsHandler,
  getGatewaysHandler,
  getRuntimeTelemetryHandler,
  getSmsOutboxHandler,
  listAccountsHandler,
  listServicesHandler,
  provisionAccountHandler,
  simulateUssdHandler,
  startServiceHandler,
  stopServiceHandler,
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
  serviceParamsSchema,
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
router.get('/logs', getDeveloperLogsHandler);
router.get('/gateways', validate({ query: gatewayHealthQuerySchema }), getGatewaysHandler);
router.post('/gateways/verify-webhook', validate({ body: verifyWebhookSchema }), verifyWebhookHandler);
router.get('/sms-outbox', getSmsOutboxHandler);
router.post('/ussd/simulate', validate({ body: simulateUssdSchema }), simulateUssdHandler);
router.post('/jobs/seat-lock-sweep', triggerSeatLockSweepHandler);
router.get('/config', getConfigHandler);
router.patch('/config', validate({ body: updateDeveloperConfigSchema }), updateConfigHandler);
router.get('/services', listServicesHandler);
router.post('/services/:id/stop', validate({ params: serviceParamsSchema }), stopServiceHandler);
router.post('/services/:id/start', validate({ params: serviceParamsSchema }), startServiceHandler);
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
